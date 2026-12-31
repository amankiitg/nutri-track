/**
 * The three mailing list routes, through the real Express app with faked stores.
 *
 * The calls that matter here are the ones that must not fail the thing that made
 * them: a saved profile and an invite both finish even when Resend refuses. The
 * admin sync is the opposite, and says so.
 */
import { readFileSync } from "node:fs";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { CallerStore } from "../src/caller-store";
import type { Config } from "../src/config";
import type { EmailSyncStore } from "../src/email-sync";
import type { GmailDraftClient } from "../src/gmail";
import type { CompletionRequest, LlmClient } from "../src/llm";
import type { ContactInput, ResendContactsClient } from "../src/resend-contacts";
import type { TrialStore } from "../src/trial";
import type { BroadcastEmailStore, BroadcastsClient } from "../src/broadcasts";

const NOW = new Date("2026-03-02T12:00:00Z");
const USER = { id: "user-1", email: "person@one.test" };

const BASE_CONFIG: Config = {
  NODE_ENV: "test",
  PORT: 8787,
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_example",
  GEMINI_API_KEY: "gemini-example",
  GEMINI_VISION_MODEL: "gemini-3.8-flash",
  ALLOWED_ORIGINS: ["http://localhost:8080"],
  DAILY_ANALYSIS_LIMIT: 20,
  ADMIN_DAILY_ANALYSIS_LIMIT: 60,
  GLOBAL_DAILY_ANALYSIS_CAP: 400,
  TRIAL_REQUIRE_EMAIL: false,
};

const llm: LlmClient = {
  async complete(request: CompletionRequest) {
    return {
      content: "{}",
      model: request.model,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: 0,
      finishReason: "STOP",
    };
  },
};

const trial: TrialStore = {
  async sendCode() {
    return { status: "invalid", code: undefined, email: undefined, invited: false };
  },
  async verifyCode() {
    return "no_code";
  },
  async startScan() {
    return { status: "ok", scans_left: 9, call_id: "call-1" };
  },
  async startAnonymousDevice() {
    return {
      status: "ok",
      device_id: "11111111-1111-4111-8111-111111111111",
      token_version: 0,
      scans_left: 10,
      scans_total: 10,
    };
  },
  async startAnonymousScan() {
    return { status: "ok", scans_left: 9, call_id: "call-1" };
  },
  async linkStatus() {
    return { status: "invalid", invited: false };
  },
  async logCall() {},
  async refundScan() {
    return { refunded: true, scansLeft: 10 };
  },
  async getScansLimit() {
    return 10;
  },
  async logFunnel() {},
};

function fakeContacts(options: { throwOnUpsert?: boolean } = {}): {
  contacts: ResendContactsClient;
  upserted: ContactInput[];
} {
  const upserted: ContactInput[] = [];
  return {
    upserted,
    contacts: {
      async upsert(contact) {
        if (options.throwOnUpsert === true) throw new Error("Resend refused");
        upserted.push(contact);
        return "unchanged";
      },
    },
  };
}

function buildApp(options: {
  isAdmin?: boolean;
  email?: string | null;
  contacts?: ResendContactsClient | null;
  sync?: EmailSyncStore;
  secret?: string | undefined;
  productEmails?: boolean;
  added?: string[];
  broadcasts?: BroadcastsClient | null;
  broadcastEmails?: BroadcastEmailStore;
}) {
  const added = options.added ?? [];
  const store: CallerStore = {
    async countCallsSince() {
      return 0;
    },
    async recordCall() {},
    async timeZone() {
      return "UTC";
    },
    async emailPreferences() {
      return { productEmails: options.productEmails ?? true, firstName: "Aman" };
    },
    async globalAnalysesToday() {
      return 0;
    },
    async emailVerified() {
      return true;
    },
    async loadPhotos() {
      return [];
    },
    async isAdmin() {
      return options.isAdmin ?? false;
    },
    async hasAllowedEmail() {
      return false;
    },
    async addAllowedEmail(email) {
      added.push(email);
    },
    async issueTrialLink(email) {
      return { email, firstName: null, version: 0 };
    },
    async markTrialLinkSent() {},
  };

  const gmail: GmailDraftClient = {
    async createDraft() {
      return "draft-1";
    },
  };

  const sync: EmailSyncStore = options.sync ?? {
    async page() {
      return [];
    },
    async counts() {
      return { eligible: 0, excluded: 0, unsubscribed: 0 };
    },
    async record() {},
  };

  const config: Config = {
    ...BASE_CONFIG,
    ...(options.secret === undefined ? {} : { EMAIL_SYNC_SECRET: options.secret }),
  };

  return createApp({
    config,
    llm,
    async verifyToken() {
      return { id: USER.id, email: options.email === undefined ? USER.email : options.email };
    },
    forCaller: () => store,
    gmail,
    inviteSender: "aman@example.com",
    trial,
    email: null,
    contacts: options.contacts === undefined ? null : options.contacts,
    broadcasts: options.broadcasts === undefined ? null : options.broadcasts,
    ...(options.broadcastEmails === undefined ? {} : { broadcastEmails: options.broadcastEmails }),
    emailSync: sync,
    now: () => NOW,
  });
}

const auth = { authorization: "Bearer a-valid-access-token" };

describe("POST /contacts/join, which no longer exists", () => {
  it("answers 404, because the list is built by the manual sync and nothing else", async () => {
    const fake = fakeContacts();
    const app = buildApp({ contacts: fake.contacts });

    const response = await request(app).post("/contacts/join").set(auth).send({});

    // A sign-up must not put anybody on the list behind the admin's back: the only writer is the
    // sync, which reads who may use the app.
    expect(response.status).toBe(404);
    expect(fake.upserted).toEqual([]);
  });
});
describe("POST /contacts/unsubscribe", () => {
  it("turns the caller's contact off and sends nothing else", async () => {
    const fake = fakeContacts();
    const app = buildApp({ contacts: fake.contacts });

    const response = await request(app).post("/contacts/unsubscribe").set(auth).send({});

    expect(response.status).toBe(200);
    expect(fake.upserted).toEqual([
      { email: "person@one.test", firstName: null, productEmails: false },
    ]);
  });

  it("still answers ok when Resend refuses", async () => {
    const app = buildApp({ contacts: fakeContacts({ throwOnUpsert: true }).contacts });
    const response = await request(app).post("/contacts/unsubscribe").set(auth).send({});
    expect(response.status).toBe(200);
  });
});

describe("POST /contacts/sync", () => {
  it("refuses a caller who is not an admin, before touching anything", async () => {
    const fake = fakeContacts();
    const app = buildApp({ contacts: fake.contacts, secret: "sync-secret" });

    const response = await request(app).post("/contacts/sync").set(auth).send({});

    expect(response.status).toBe(403);
    expect(fake.upserted).toEqual([]);
  });

  it("answers the counters and records what it did", async () => {
    const recorded: unknown[] = [];
    const sync: EmailSyncStore = {
      async page() {
        return [];
      },
      async counts() {
        return { eligible: 4, excluded: 3, unsubscribed: 1 };
      },
      async record(state) {
        recorded.push(state);
      },
    };
    const app = buildApp({ contacts: fakeContacts().contacts, isAdmin: true, secret: "s", sync });

    const response = await request(app).post("/contacts/sync").set(auth).send({});

    expect(response.status).toBe(200);
    // An empty list is now visibly an empty list rather than a zero that could have meant
    // anything: checked is 0, and every bucket with it.
    expect(response.body).toEqual({
      checked: 0,
      added: 0,
      alreadyUpToDate: 0,
      namesUpdated: 0,
      failed: 0,
      firstError: null,
      excluded: 3,
      unsubscribed: 1,
    });
    expect(recorded).toEqual([
      {
        checked: 0,
        added: 0,
        already: 0,
        names: 0,
        failed: 0,
        excluded: 3,
        unsubscribed: 1,
        firstError: null,
      },
    ]);
  });

  it("rate limits a second press inside a minute", async () => {
    const app = buildApp({ contacts: fakeContacts().contacts, isAdmin: true, secret: "s" });

    const first = await request(app).post("/contacts/sync").set(auth).send({});
    const second = await request(app).post("/contacts/sync").set(auth).send({});

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(second.headers["retry-after"]).toBeDefined();
  });

  it("says it is not set up when the secret is absent", async () => {
    const app = buildApp({ contacts: fakeContacts().contacts, isAdmin: true, secret: undefined });
    const response = await request(app).post("/contacts/sync").set(auth).send({});
    expect(response.status).toBe(503);
  });
});

describe("POST /invite", () => {
  it("adds the address even when the contact upsert fails", async () => {
    const added: string[] = [];
    const fake = fakeContacts({ throwOnUpsert: true });
    const app = buildApp({ contacts: fake.contacts, isAdmin: true, added });

    const response = await request(app)
      .post("/invite")
      .set(auth)
      .send({ email: "New.Person@Example.com", firstName: "New" });

    expect(response.status).toBe(200);
    expect(added).toEqual(["new.person@example.com"]);

    // The upsert is fire and forget, so the request finishing first is the point.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.upserted).toEqual([]);
  });
});


describe("the broadcast draft routes", () => {
  const email = {
    name: "new-year-2027",
    subject: "Happy New Year from NutriTrack",
    preview: "A fresh start, still free.",
    html: "<html>body</html>",
    text: "plain",
  };
  const emails: BroadcastEmailStore = {
    list: () => [{ name: email.name, subject: email.subject, preview: email.preview }],
    get: (name) => {
      if (name !== email.name) throw new Error("Unknown broadcast email.");
      return email;
    },
  };
  function fakeBroadcasts(existing: Array<{ id: string; name: string; status: string }> = []) {
    const created: string[] = [];
    const client: BroadcastsClient = {
      async list() {
        return existing;
      },
      async createDraft(e) {
        created.push(e.name);
        return { id: "draft-1" };
      },
    };
    return { client, created };
  }

  it("is admin only", async () => {
    const { client } = fakeBroadcasts();
    const app = buildApp({ broadcasts: client, broadcastEmails: emails });
    expect((await request(app).get("/broadcasts").set(auth)).status).toBe(403);
    expect((await request(app).post("/broadcasts/draft").set(auth).send({ name: email.name })).status).toBe(403);
  });

  it("lists emails with their subject and preview and flags an existing draft", async () => {
    const { client } = fakeBroadcasts([{ id: "b1", name: email.name, status: "draft" }]);
    const app = buildApp({ isAdmin: true, broadcasts: client, broadcastEmails: emails });
    const response = await request(app).get("/broadcasts").set(auth);
    expect(response.status).toBe(200);
    expect(response.body.emails[0]).toEqual({
      name: email.name,
      subject: email.subject,
      preview: email.preview,
      existingDraftId: "b1",
    });
    expect(response.text).not.toContain("<html>body</html>");
  });

  it("creates a draft and returns the broadcasts page link", async () => {
    const { client, created } = fakeBroadcasts();
    const app = buildApp({ isAdmin: true, broadcasts: client, broadcastEmails: emails });
    const response = await request(app).post("/broadcasts/draft").set(auth).send({ name: email.name });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: "draft-1",
      name: email.name,
      url: "https://resend.com/broadcasts",
    });
    expect(created).toEqual([email.name]);
    // The response never carries the HTML body.
    expect(response.text).not.toContain("<html>body</html>");
  });

  it("refuses a duplicate draft and an unknown email, and says so when not configured", async () => {
    const { client, created } = fakeBroadcasts([{ id: "b1", name: email.name, status: "draft" }]);
    const app = buildApp({ isAdmin: true, broadcasts: client, broadcastEmails: emails });
    const duplicate = await request(app).post("/broadcasts/draft").set(auth).send({ name: email.name });
    expect(duplicate.status).toBe(409);
    expect(created).toEqual([]);

    const missing = await request(app).post("/broadcasts/draft").set(auth).send({ name: "nope" });
    expect(missing.status).toBe(404);

    const unconfigured = buildApp({ isAdmin: true, broadcasts: null, broadcastEmails: emails });
    expect((await request(unconfigured).get("/broadcasts").set(auth)).status).toBe(503);
    expect(
      (await request(unconfigured).post("/broadcasts/draft").set(auth).send({ name: email.name })).status,
    ).toBe(503);
  });

  it("has no send or schedule path in the broadcasts client or routes", () => {
    const source = readFileSync(new URL("../src/broadcasts.ts", import.meta.url), "utf8");
    for (const forbidden of ["/send", "/schedule", "send_at", "scheduled_at"]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
