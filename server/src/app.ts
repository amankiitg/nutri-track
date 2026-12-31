/**
 * The HTTP layer: CORS, auth, validation, and one place that turns a thrown error
 * into a response.
 *
 * Everything it needs is a parameter, so a test can build the app with a fake
 * verifier, a fake store and a fake model client and exercise the real routing,
 * status codes and headers.
 */
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { bearerToken, type TokenVerifier, type VerifiedUser } from "./auth";
import type { CallerStore } from "./caller-store";
import type { Config } from "./config";
import type { EmailSyncStore } from "./email-sync";
import { syncAudience, upsertOneContact } from "./email-sync";
import type { GmailDraftClient } from "./gmail";
import { invite } from "./invite";
import type { FunnelEvent, TrialParseOutcome } from "./trial";
import type { LlmClient } from "./llm";
import { ApiError, isApiError } from "./errors";
import { log } from "./log";
import { parseMeal } from "./parse-meal";
import type { EmailClient } from "./resend";
import { BROADCAST_NAME, BROADCASTS_PAGE, createEmailStore, type BroadcastEmailStore, type BroadcastsClient } from "./broadcasts";
import type { ResendContactsClient } from "./resend-contacts";
import {
  assertPathsOwnedBy,
  inviteRequestSchema,
  parseMealRequestSchema,
  trialFunnelSchema,
} from "./schemas";
import type { IssuedTrialLink } from "./caller-store";

/**
 * What a person sees when the day's ceiling is reached.
 *
 * One sentence, shared by the refusal and by the client's error mapping: the two used to differ, and
 * a person reading "try later" on one screen and the raw error code on the next learned nothing
 * about when to come back.
 */
export const GLOBAL_LIMIT_MESSAGE = "We're at today's limit, try again tomorrow.";
import {
  clientIp,
  parseAnonymousTrialMeal,
  parseTrialMeal,
  TRIAL_LINK_BASE,
  TRIAL_LINK_EXPIRED_MESSAGE,
  TRIAL_UNAVAILABLE_MESSAGE,
  type TrialStore,
} from "./trial";
import { signAnonymousTrialToken, signTrialToken, verifyTrialToken } from "./trial-token";
import { verifyTurnstile } from "./turnstile";

export interface AppDeps {
  config: Config;
  llm: LlmClient;
  verifyToken: TokenVerifier;
  /** Builds the caller-scoped store. Each call carries that caller's token. */
  forCaller: (user: VerifiedUser, accessToken: string) => CallerStore;
  /** Null when the invite feature is not configured; /invite then says so. */
  gmail: GmailDraftClient | null;
  /** The mailbox the drafts are created in. Null when the feature is not configured. */
  inviteSender: string | null;
  /** The trial store, over the anon client. Always built; the routes gate on config. */
  trial: TrialStore;
  /** Null without RESEND_API_KEY; the trial route says the trial is unavailable. */
  email: EmailClient | null;
  /**
   * The mailing list's contacts client. Null without a contacts key
   * (RESEND_CONTACTS_API_KEY, or RESEND_API_KEY as its fallback) and
   * RESEND_AUDIENCE_ID; /contacts/sync then answers that the mailing list is not set
   * up, and /contacts/unsubscribe answers ok without writing anything.
   */
  contacts: ResendContactsClient | null;
  /**
   * Resend broadcast drafts. Built when a contacts key (RESEND_CONTACTS_API_KEY or
   * RESEND_API_KEY) and RESEND_AUDIENCE_ID are set; null otherwise, and the broadcast
   * routes then say they are not set up.
   */
  broadcasts?: BroadcastsClient | null;
  /** The committed emails in emails/. Defaults to the filesystem store. */
  broadcastEmails?: BroadcastEmailStore;
  /**
   * The read of who is eligible. Always present, and inert without
   * EMAIL_SYNC_SECRET: the database compares the argument against Vault.
   */
  emailSync: EmailSyncStore;
  now?: () => Date;
}

/**
 * One sync per minute per admin.
 *
 * Chosen, not measured: a run is two requests per contact and there is no reason to
 * press the button twice inside a minute. It is a guard against a stuck client, not
 * a security boundary; the route is already admin-only.
 */
const CONTACT_SYNC_COOLDOWN_MS = 60_000;

/** One line for a route whose whole job is to not fail the thing that called it. */
const BROADCASTS_NOT_SET_UP =
  "Broadcasts are not set up on this service: RESEND_CONTACTS_API_KEY (or RESEND_API_KEY) and RESEND_AUDIENCE_ID must both be set.";

const CONTACTS_NOT_SET_UP =
  "The mailing list is not set up on this service: RESEND_AUDIENCE_ID and EMAIL_SYNC_SECRET must both be set. The sync reads the list through email_sync_page, which compares EMAIL_SYNC_SECRET with Vault's email_sync_server_secret.";

/**
 * Counts one funnel step, and never lets that count fail the request it is counting.
 *
 * Two rules, and both matter more than the count. It is **not awaited** at any call site, so a
 * slow counter cannot delay a tap, an analysis or a refusal; and a failure is logged and
 * swallowed, so a broken counter cannot fail either. A missing data point is a gap in a graph,
 * which is a smaller problem than a trial that does not work.
 */
function recordFunnel(deps: AppDeps, event: FunnelEvent, ip: string | null): void {
  void deps.trial.logFunnel(event, ip).catch(() => {
    log("warn", "funnel event not recorded", { event });
  });
}

/** Turns Zod's issues into something a client can act on. */
function validationError(error: z.ZodError): ApiError {
  return new ApiError(400, "invalid_request", "The request body is not valid.", {
    details: error.issues.map((issue) => ({
      path: issue.path.join(".") || "(root)",
      message: issue.message,
    })),
  });
}

const trialSendCodeSchema = z.object({
  email: z.string().min(3).max(254),
  firstName: z.string().max(60).optional().default(""),
  turnstileToken: z.string().min(1),
});

const trialLinkSchema = z.object({ token: z.string().min(1).max(4000) });

const trialLinkIssueSchema = z.object({
  email: z.string().min(3).max(254),
  firstName: z.string().max(60).nullable().optional(),
});

const trialVerifyCodeSchema = z.object({
  email: z.string().min(3).max(254),
  code: z.string().min(1).max(10),
});

const trialStartSchema = z.object({
  turnstileToken: z.string().min(1),
  /** The browser's existing device row, so a reissued token keeps its scan count. */
  deviceId: z.string().uuid().nullish(),
});

const trialParseSchema = z
  .object({
    token: z.string().min(1),
    text: z.string().trim().max(2000).nullish(),
    photos: z
      .array(z.object({ base64: z.string().min(1), mimeType: z.string().min(1) }))
      .max(3)
      .default([]),
    eatenAt: z.string().datetime({ offset: true }).optional(),
    mealType: z.enum(["breakfast", "lunch", "dinner", "snack"]).nullish(),
  })
  .superRefine((value, ctx) => {
    if (!value.text && value.photos.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["text"],
        message: "provide a description or at least one photo",
      });
    }
  });

/**
 * The trial's required secrets, or a 503. After this returns each value is present.
 *
 * Resend is only on the email path, and only required when TRIAL_REQUIRE_EMAIL is true.
 * The anonymous flow must work with no Resend key at all.
 */
function requireTrialSecrets(config: Config): { turnstile: string; token: string } {
  const { TURNSTILE_SECRET, RESEND_API_KEY, TRIAL_TOKEN_SECRET, TRIAL_SERVER_SECRET } = config;
  if (
    TURNSTILE_SECRET === undefined ||
    TRIAL_TOKEN_SECRET === undefined ||
    TRIAL_SERVER_SECRET === undefined
  ) {
    throw new ApiError(503, "internal_error", TRIAL_UNAVAILABLE_MESSAGE);
  }
  if (config.TRIAL_REQUIRE_EMAIL && RESEND_API_KEY === undefined) {
    throw new ApiError(503, "internal_error", TRIAL_UNAVAILABLE_MESSAGE);
  }
  return { turnstile: TURNSTILE_SECRET, token: TRIAL_TOKEN_SECRET };
}

/**
 * Signs an issued link into its URL, or null when the trial has no token secret. The token is
 * the same one the code flow issues, plus the mailbox's current version and the name to greet.
 */
function linkSigner(deps: AppDeps): ((issued: IssuedTrialLink) => string) | null {
  const secret = deps.config.TRIAL_TOKEN_SECRET;
  if (secret === undefined) return null;
  return (issued) =>
    TRIAL_LINK_BASE +
    signTrialToken(issued.email, secret, (deps.now?.() ?? new Date()).getTime(), {
      version: issued.version,
      firstName: issued.firstName,
    });
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  /** One clock for signing and verifying trial tokens, so a test can freeze both. */
  const nowMs = (): number => (deps.now?.() ?? new Date()).getTime();
  /** When each admin last pressed Sync now, in memory. See CONTACT_SYNC_COOLDOWN_MS. */
  const lastContactSyncAt = new Map<string, number>();

  // Render terminates TLS upstream, so trust its header for req.ip and the logs.
  app.set("trust proxy", true);
  app.disable("x-powered-by");
  // The trial parse carries resized photos as base64, which a 128kb body cap would
  // refuse. This larger, route-scoped parser runs first so the rest of the service
  // keeps its small cap.
  app.use("/trial/parse", express.json({ limit: "8mb" }));
  app.use(express.json({ limit: "128kb" }));

  app.use(
    cors({
      origin(origin, callback) {
        // No Origin header: a same-origin request, curl, or a health check.
        if (!origin) {
          callback(null, true);
          return;
        }
        if (deps.config.ALLOWED_ORIGINS.includes(origin)) {
          callback(null, true);
          return;
        }
        // Refused before any handler runs. The browser will not see this body,
        // because there will be no CORS headers to let it read the response — the
        // message is for whoever is looking at curl or the logs.
        callback(new ApiError(403, "forbidden", `Origin ${origin} is not an allowed origin.`));
      },
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      maxAge: 86_400,
    }),
  );

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  /**
   * What the caller is allowed today, so the app never hardcodes it.
   *
   * The Settings card has to print "of 20 left today", and the admin page has to print a per-user
   * number. Both used to come from a constant compiled into the browser, which meant an operator
   * changing `DAILY_ANALYSIS_LIMIT` on the server would move the enforcement and leave the promise on
   * screen behind. This is the one place that answers the question, and it answers it from the same
   * configuration `parse-meal` enforces.
   *
   * It needs a token like every other route: the answer depends on who is asking, because an admin
   * gets a different number. Nothing secret is in the body.
   */
  app.get("/analysis-limit", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);

    const admin = await deps.forCaller(user, token).isAdmin();
    const daily = deps.config.DAILY_ANALYSIS_LIMIT;
    const adminLimit = deps.config.ADMIN_DAILY_ANALYSIS_LIMIT;

    const globalUsed = await deps.forCaller(user, token).globalAnalysesToday();

    res.json({
      daily,
      admin: adminLimit,
      limit: admin ? adminLimit : daily,
      global: { used: globalUsed, cap: deps.config.GLOBAL_DAILY_ANALYSIS_CAP },
    });
  });

  app.post("/parse-meal", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);

    const parsed = parseMealRequestSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    assertPathsOwnedBy(user.id, parsed.data.photoPaths);

    const store = deps.forCaller(user, token);

    // Two guards before the model is asked, in this order because the first is about the account
    // and the second about the day. Both are checks the screens cannot make for us: the per-user
    // limit is about one account, and neither of these is.
    if (!(await store.emailVerified())) {
      throw new ApiError(
        403,
        "email_unverified",
        "Confirm your email address first. The link in your inbox is what proves it.",
      );
    }

    const usedToday = await store.globalAnalysesToday();
    const cap = deps.config.GLOBAL_DAILY_ANALYSIS_CAP;
    if (usedToday >= cap) {
      log("warn", "global analysis cap reached", { usedToday, cap });
      throw new ApiError(429, "global_limit", GLOBAL_LIMIT_MESSAGE);
    }

    const outcome = await parseMeal(parsed.data, {
      config: deps.config,
      llm: deps.llm,
      store,
      ...(deps.now ? { now: deps.now } : {}),
    });

    log("info", "parsed a meal", {
      userId: user.id,
      source: outcome.source,
      items: outcome.items.length,
      attempts: outcome.attempts,
      model: outcome.model,
    });

    res.json(outcome);
  });

  /**
   * Invite someone: one action, two halves, no drift.
   *
   * Admin-only, and enforced here rather than by hiding the button in the UI. `is_admin()` is
   * asked with the caller's own token, so `auth.uid()` inside it is the caller and the answer
   * cannot be influenced by the request body. The insert is gated a second time by the
   * `allowed_emails` policy, which also admits only an admin — so a bug in this check still does
   * not let a stranger add an address.
   */
  app.post("/invite", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);

    const parsed = inviteRequestSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const store = deps.forCaller(user, token);
    if (!(await store.isAdmin())) {
      throw new ApiError(403, "forbidden", "Only an admin can invite people.");
    }

    if (deps.gmail === null || deps.inviteSender === null) {
      throw new ApiError(503, "internal_error", "Inviting is not set up on the server yet.");
    }

    // No trial link: both emails point at the plain /try page, so drafting signs nothing.
    const outcome = await invite(parsed.data, {
      store,
      gmail: deps.gmail,
    });

    // The address itself is not logged. Who was invited is recorded in `allowed_emails`, which is
    // where that belongs; a log line would be a third copy of it that nobody ever purges.
    log("info", "invite drafted", {
      adminId: user.id,
      alreadyInvited: outcome.alreadyInvited,
    });

    // The mailing list is not touched here: it is built by the admin's manual sync, so
    // drafting an invite and adding a contact are separate actions.

    res.json(outcome);
  });

  /**
   * The Settings switch turned off: make sure Resend knows.
   *
   * The profile write that records the choice is the browser's, under RLS; this
   * endpoint only mirrors it, and it only ever turns the contact off. There is no
   * route here that turns it back on, on purpose: the sync never re-subscribes an
   * address, because Resend may hold an unsubscribe this app never saw.
   */
  app.post("/contacts/unsubscribe", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);

    if (deps.contacts !== null && user.email !== null) {
      await upsertOneContact(deps.contacts, {
        email: user.email,
        firstName: null,
        productEmails: false,
      });
    }
    res.json({ ok: true });
  });

  /**
   * Sync the whole list, from the admin page. Admin only, asked of the database with
   * the caller's own token, and rate limited so a stuck button is one run a minute.
   *
   * The addresses never come back: the response is seven numbers and the first
   * refusal's sentence, which is what the card shows.
   */
  app.post("/contacts/sync", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);

    const store = deps.forCaller(user, token);
    if (!(await store.isAdmin())) {
      throw new ApiError(403, "forbidden", "Only an admin can sync the mailing list.");
    }

    if (deps.contacts === null || deps.config.EMAIL_SYNC_SECRET === undefined) {
      throw new ApiError(503, "internal_error", CONTACTS_NOT_SET_UP);
    }

    const now = nowMs();
    const last = lastContactSyncAt.get(user.id);
    if (last !== undefined && now - last < CONTACT_SYNC_COOLDOWN_MS) {
      const retryAfter = Math.max(1, Math.ceil((CONTACT_SYNC_COOLDOWN_MS - (now - last)) / 1000));
      throw new ApiError(
        429,
        "rate_limited",
        "The mailing list was synced a moment ago. Try again shortly.",
        { headers: { "Retry-After": String(retryAfter) } },
      );
    }
    lastContactSyncAt.set(user.id, now);

    const result = await syncAudience({
      store: deps.emailSync,
      contacts: deps.contacts,
    });

    // Counts only. Who is on the list is the database's answer, not a log line.
    log("info", "mailing list synced", {
      adminId: user.id,
      checked: result.checked,
      added: result.added,
      already: result.alreadyUpToDate,
      names: result.namesUpdated,
      failed: result.failed,
      excluded: result.excluded,
      unsubscribed: result.unsubscribed,
    });

    res.json(result);
  });

  /**
   * The broadcasts list, for the admin card: each email in emails/ with its subject and
   * preview, plus whether a Resend draft with the same name already exists. Admin only;
   * never returns the HTML body.
   */
  app.get("/broadcasts", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);
    const store = deps.forCaller(user, token);
    if (!(await store.isAdmin())) {
      throw new ApiError(403, "forbidden", "Only an admin can see the broadcasts.");
    }
    const broadcasts = deps.broadcasts ?? null;
    if (broadcasts === null) {
      throw new ApiError(503, "internal_error", BROADCASTS_NOT_SET_UP);
    }
    const emails = (deps.broadcastEmails ?? createEmailStore()).list();
    const existing = await broadcasts.list();
    res.json({
      resendUrl: BROADCASTS_PAGE,
      emails: emails.map((email) => {
        const draft = existing.find((b) => b.name === email.name && b.status === "draft");
        return { ...email, existingDraftId: draft?.id ?? null };
      }),
    });
  });

  /**
   * Create a Resend broadcast DRAFT for one email in emails/. Admin only, and a draft
   * only: nothing here sends or schedules. A draft with the same name is refused so a
   * second press cannot make a duplicate.
   */
  app.post("/broadcasts/draft", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);
    const store = deps.forCaller(user, token);
    if (!(await store.isAdmin())) {
      throw new ApiError(403, "forbidden", "Only an admin can create a broadcast draft.");
    }
    const broadcasts = deps.broadcasts ?? null;
    if (broadcasts === null) {
      throw new ApiError(503, "internal_error", BROADCASTS_NOT_SET_UP);
    }
    const parsed = z.object({ name: z.string().regex(BROADCAST_NAME) }).safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, "invalid_request", "Choose a broadcast email.");
    }
    let email;
    try {
      email = (deps.broadcastEmails ?? createEmailStore()).get(parsed.data.name);
    } catch {
      throw new ApiError(404, "invalid_request", "No broadcast email with that name.");
    }
    const existing = await broadcasts.list();
    const duplicate = existing.find((b) => b.name === email.name && b.status === "draft");
    if (duplicate !== undefined) {
      throw new ApiError(
        409,
        "invalid_request",
        "A draft named " + email.name + " already exists in Resend. Open the broadcasts page to find it.",
      );
    }
    const created = await broadcasts.createDraft(email);
    log("info", "broadcast draft created", { adminId: user.id, name: email.name, draftId: created.id });
    res.json({ id: created.id, name: email.name, url: BROADCASTS_PAGE });
  });

  /**
   * The trial's per-mailbox scan limit, read from trial_settings so the /try page
   * never hardcodes "10". Gated like the other trial routes: without the four
   * secrets the trial is unavailable, so this answers 503 and the page shows that.
   */
  app.get("/trial/settings", async (_req: Request, res: Response) => {
    requireTrialSecrets(deps.config);
    const scansLimit = await deps.trial.getScansLimit();
    // The server's flag is the one the page follows, so /try and this service cannot
    // disagree about which flow to offer. VITE_TRIAL_REQUIRE_EMAIL is only the default
    // before this answer arrives.
    res.json({ scans_limit: scansLimit, require_email: deps.config.TRIAL_REQUIRE_EMAIL });
  });

  /**
   * The anonymous trial's first step: prove a person, issue a device row, sign a token.
   *
   * No email, no code, no Resend. Turnstile is verified before the database is touched,
   * because this is the only way to mint an anonymous token. The response carries the
   * device id as well as the token, so the browser can keep both in localStorage and a
   * later reissue does not reset its scan count.
   *
   * The email flow's routes stay live above; this one is refused only while
   * TRIAL_REQUIRE_EMAIL is on, which is what makes the switch a switch.
   */
  app.post("/trial/start", async (req: Request, res: Response) => {
    const secrets = requireTrialSecrets(deps.config);
    if (deps.config.TRIAL_REQUIRE_EMAIL) {
      throw new ApiError(409, "email_required", "Enter your email to see your results.");
    }

    const parsed = trialStartSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const ip = clientIp(req.headers, req.ip);
    const human = await verifyTurnstile(secrets.turnstile, parsed.data.turnstileToken, ip);
    if (!human) {
      recordFunnel(deps, "turnstile_failed", ip);
      throw new ApiError(403, "forbidden", "Could not verify you are a person. Try again.");
    }

    const started = await deps.trial.startAnonymousDevice(ip, parsed.data.deviceId ?? null);
    if (started.status !== "ok" || started.device_id === undefined) {
      throw new ApiError(503, "internal_error", TRIAL_UNAVAILABLE_MESSAGE);
    }

    const token = signAnonymousTrialToken(started.device_id, secrets.token, nowMs(), {
      version: started.token_version ?? 0,
    });

    recordFunnel(deps, "token_issued", ip);
    log("info", "anonymous trial started", { scansTotal: started.scans_total ?? null });
    res.json({
      status: "ok",
      token,
      device_id: started.device_id,
      scans_left: started.scans_left,
      scans_total: started.scans_total ?? null,
    });
  });

  /**
   * The two funnel steps the page reports about itself: it opened, and Analyse was tapped.
   *
   * Open on purpose, because an anonymous visitor has no session to present, and harmless because
   * it writes one counter: the body may name only those two events, and the database caps each at
   * 20 a day per hashed address. The answer is 204 whatever the count did, so a page never waits
   * on telemetry or shows an error about it.
   */
  app.post("/trial/funnel", async (req: Request, res: Response) => {
    const parsed = trialFunnelSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    recordFunnel(deps, parsed.data.event, clientIp(req.headers, req.ip));
    res.status(204).end();
  });

  /**
   * Step 1 of the trial: verify a person, send a code, and never create an account.
   *
   * Turnstile is verified server-side *before* trial_send_code is called, and that
   * ordering is load-bearing: the secret gate means this route is the only way to ask
   * for a code, so the anti-bot check must run first or a script that is not a person
   * could mint codes. The code is generated and hashed inside the database function,
   * so this service only ever sees the plaintext long enough to email it.
   */
  app.post("/trial/send-code", async (req: Request, res: Response) => {
    const secrets = requireTrialSecrets(deps.config);
    const parsed = trialSendCodeSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const ip = clientIp(req.headers, req.ip);
    const human = await verifyTurnstile(secrets.turnstile, parsed.data.turnstileToken, ip);
    if (!human) {
      throw new ApiError(403, "forbidden", "Could not verify you are a person. Try again.");
    }

    const result = await deps.trial.sendCode(parsed.data.email, parsed.data.firstName, ip);

    if (result.status === "sent") {
      if (deps.email === null || result.code === undefined || result.email === undefined) {
        throw new ApiError(503, "internal_error", TRIAL_UNAVAILABLE_MESSAGE);
      }
      await deps.email.send({
        to: result.email,
        subject: "Your NutriTrack trial code",
        text: "Your NutriTrack trial code is " + result.code + ". It expires in 10 minutes.",
      });
      log("info", "trial code sent", { codePresent: true });
      res.json({ status: "sent", email: result.email, invited: result.invited ?? false });
      return;
    }
    if (result.status === "invalid") {
      throw new ApiError(400, "invalid_request", "That address is not valid.");
    }
    if (result.status === "rate_limited") {
      throw new ApiError(429, "trial_busy", "Trial is busy right now. Request an invite instead.");
    }
    throw new ApiError(400, "invalid_request", "Could not start the trial.");
  });

  /** Step 2: prove the code, receive a signed trial token. */
  app.post("/trial/verify-code", async (req: Request, res: Response) => {
    const secrets = requireTrialSecrets(deps.config);
    const parsed = trialVerifyCodeSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const status = await deps.trial.verifyCode(parsed.data.email, parsed.data.code);
    if (status === "ok") {
      // The token carries the mailbox's current version so a later revoke reaches it. The code
      // is already spent, so a failure to read the version must not fail the sign-in: version 0
      // is the column's default and right for every mailbox that was never revoked.
      let version = 0;
      try {
        const link = await deps.trial.linkStatus(parsed.data.email, null);
        if (link.status === "ok" && link.token_version !== undefined) version = link.token_version;
      } catch {
        log("error", "trial version not read at verify", {});
      }
      const token = signTrialToken(parsed.data.email, secrets.token, nowMs(), { version });
      res.json({ status: "ok", token });
      return;
    }
    res.json({ status });
  });

  /**
   * A personal trial link, opened: is it still good, and who is it for?
   *
   * No email, code or Turnstile: the signed token is the proof, and the database decides the
   * rest (the version must be current, and an address with an account is sent to sign in).
   * Expired, forged and revoked all answer the same way, because the person's next step is the
   * same: ask for a new one.
   */
  app.post("/trial/link", async (req: Request, res: Response) => {
    const secrets = requireTrialSecrets(deps.config);
    const parsed = trialLinkSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const verified = verifyTrialToken(parsed.data.token, secrets.token, nowMs());
    // A device token is not a personal link. It answers the same way a forged one does.
    if (!verified.ok || verified.kind !== "email") {
      res.json({ status: "expired", message: TRIAL_LINK_EXPIRED_MESSAGE });
      return;
    }

    const link = await deps.trial.linkStatus(verified.email, verified.version);
    if (link.status === "ok") {
      res.json({
        status: "ok",
        email: verified.email,
        firstName: link.first_name ?? verified.firstName,
        scansLeft: link.scans_left ?? 0,
        scansTotal: link.scans_total ?? null,
        invited: link.invited ?? false,
      });
      return;
    }
    res.json({ status: "expired", message: TRIAL_LINK_EXPIRED_MESSAGE });
  });

  /**
   * An admin copies someone's trial link. Admin-only, checked with the caller's own token, and
   * the database function checks again. The link is recorded as sent at once: copying it is
   * the admin sending it by hand.
   */
  app.post("/trial/link/issue", async (req: Request, res: Response) => {
    const token = bearerToken(req.get("authorization"));
    const user = await deps.verifyToken(token);

    const parsed = trialLinkIssueSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const store = deps.forCaller(user, token);
    if (!(await store.isAdmin())) {
      throw new ApiError(403, "forbidden", "Only an admin can create trial links.");
    }

    const sign = linkSigner(deps);
    if (sign === null) throw new ApiError(503, "internal_error", TRIAL_UNAVAILABLE_MESSAGE);

    const issued = await store.issueTrialLink(parsed.data.email, parsed.data.firstName ?? null);
    const url = sign(issued);
    await store.markTrialLinkSent(issued.email);

    log("info", "trial link issued", { adminId: user.id });
    res.json({ url, email: issued.email, firstName: issued.firstName });
  });

  /** Step 3: a scan. The photo is analysed in memory and never stored. */
  app.post("/trial/parse", async (req: Request, res: Response) => {
    const secrets = requireTrialSecrets(deps.config);
    const parsed = trialParseSchema.safeParse(req.body);
    if (!parsed.success) throw validationError(parsed.error);

    const verified = verifyTrialToken(parsed.data.token, secrets.token, nowMs());
    if (!verified.ok) {
      throw new ApiError(401, "trial_link_expired", TRIAL_LINK_EXPIRED_MESSAGE);
    }

    const ip = clientIp(req.headers, req.ip);
    const eatenAt = parsed.data.eatenAt === undefined ? new Date() : new Date(parsed.data.eatenAt);
    const meal = {
      ip,
      text: parsed.data.text ?? null,
      photos: parsed.data.photos.map((photo) => ({
        base64: photo.base64,
        mimeType: photo.mimeType,
      })),
      mealType: parsed.data.mealType ?? null,
      eatenAt,
    };

    let outcome: TrialParseOutcome;
    try {
      outcome =
        verified.kind === "anonymous"
          ? await parseAnonymousTrialMeal(
              { deviceId: verified.deviceId, version: verified.version, ...meal },
              { config: deps.config, llm: deps.llm, trial: deps.trial },
            )
          : await parseTrialMeal(
              { email: verified.email, version: verified.version, ...meal },
              { config: deps.config, llm: deps.llm, trial: deps.trial },
            );
    } catch (error) {
      // Three refusals, three different stories. Out of scans is the funnel's last step; a busy
      // or rate-limited trial is capacity, which the funnel does not describe; anything else is
      // an analysis that did not come back.
      if (isApiError(error) && error.code === "trial_exhausted") {
        recordFunnel(deps, "limit_reached", ip);
      } else if (!(isApiError(error) && error.code === "trial_busy")) {
        recordFunnel(deps, "analysis_error", ip);
      }
      throw error;
    }

    // A no-food answer is its own step: counting it as ok would read as though a meal was
    // found, and as an error would blame the model for being right.
    recordFunnel(deps, outcome.no_food ? "analysis_no_food" : "analysis_ok", ip);
    log("info", "parsed a trial meal", {
      items: outcome.items.length,
      attempts: outcome.attempts,
      model: outcome.model,
    });

    res.json(outcome);
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: "invalid_request", message: "No such route." } });
  });
  app.use((error: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (isApiError(error)) {
      for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
      if (error.status >= 500) {
        log("error", error.message, { code: error.code, path: req.path });
      }
      res.status(error.status).json({
        error: { code: error.code, message: error.message, details: error.details ?? null },
      });
      return;
    }

    // Anything else is a bug. Log it in full; tell the client nothing.
    log("error", "unhandled error", {
      path: req.path,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      stack: error instanceof Error ? (error.stack ?? null) : null,
    });
    res.status(500).json({
      error: { code: "internal_error", message: "Something went wrong.", details: null },
    });
  });

  return app;
}
