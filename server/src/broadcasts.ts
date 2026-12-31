/**
 * Broadcast emails and the Resend broadcast DRAFT client.
 *
 * The emails are the committed files in `emails/` (rendered by tools/email/render.ts).
 * Subject and preview are read from the generated HTML header comment, never from the
 * filename. Creating a draft calls `POST /broadcasts` only: this module has no send or
 * schedule path, and the API key is never logged or put in an error.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const BROADCAST_FROM = "Aman at NutriTrack <hello@tracknutri.app>";
export const BROADCASTS_PAGE = "https://resend.com/broadcasts";
const BROADCASTS_URL = "https://api.resend.com/broadcasts";

export interface BroadcastEmail {
  name: string;
  subject: string;
  preview: string;
  html: string;
  text: string;
}

export interface BroadcastEmailSummary {
  name: string;
  subject: string;
  preview: string;
}

/** A directory of broadcast emails. Production reads `emails/`; tests pass a fake. */
export interface BroadcastEmailStore {
  list(): BroadcastEmailSummary[];
  get(name: string): BroadcastEmail;
}

/** Reads Subject and Preview from the generated-file comment in the HTML. */
export function parseBroadcastHeader(html: string): { subject: string; preview: string } {
  const subject = html.match(/^\s*Subject:\s*(.+)$/m)?.[1]?.trim();
  const preview = html.match(/^\s*Preview:\s*(.+)$/m)?.[1]?.trim();
  if (subject === undefined || subject === "" || preview === undefined || preview === "") {
    throw new Error("This email's HTML has no Subject/Preview header.");
  }
  return { subject, preview };
}

export const BROADCAST_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Where `emails/` is, locally and in the built service (dist/emails is copied at build). */
function findEmailsDir(): string | null {
  const candidates = [
    fileURLToPath(new URL("./emails/", import.meta.url)),
    fileURLToPath(new URL("../emails/", import.meta.url)),
    fileURLToPath(new URL("../../emails/", import.meta.url)),
    join(process.cwd(), "emails"),
    join(process.cwd(), "../emails"),
  ];
  return candidates.find((dir) => existsSync(dir)) ?? null;
}

export function createEmailStore(dir: string | null = findEmailsDir()): BroadcastEmailStore {
  function file(name: string): { html: string; text: string } {
    if (!BROADCAST_NAME.test(name)) throw new Error("Unknown broadcast email.");
    if (dir === null) throw new Error("The broadcast emails are not available on this service.");
    const htmlPath = join(dir, name + ".html");
    const textPath = join(dir, name + ".txt");
    if (!existsSync(htmlPath) || !existsSync(textPath)) throw new Error("Unknown broadcast email.");
    return { html: readFileSync(htmlPath, "utf8"), text: readFileSync(textPath, "utf8") };
  }
  return {
    list() {
      if (dir === null) return [];
      return readdirSync(dir)
        .filter((entry) => entry.endsWith(".html"))
        .map((entry) => entry.slice(0, -5))
        .filter((name) => BROADCAST_NAME.test(name) && existsSync(join(dir, name + ".txt")))
        .sort()
        .map((name) => {
          const { html } = file(name);
          return { name, ...parseBroadcastHeader(html) };
        });
    },
    get(name) {
      const { html, text } = file(name);
      return { name, ...parseBroadcastHeader(html), html, text };
    },
  };
}

export interface ResendBroadcastSummary {
  id: string;
  name: string;
  status: string;
}

export interface BroadcastsClient {
  list(): Promise<ResendBroadcastSummary[]>;
  createDraft(email: BroadcastEmail): Promise<{ id: string }>;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export function createResendBroadcastsClient(options: {
  apiKey: string;
  audienceId: string;
  fetchImpl?: FetchLike;
}): BroadcastsClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  async function request(init: RequestInit): Promise<Response> {
    try {
      return await fetchImpl(BROADCASTS_URL, {
        ...init,
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + options.apiKey,
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error("Could not reach the email service.");
    }
  }
  return {
    async list() {
      let response: Response;
      try {
        response = await fetchImpl(BROADCASTS_URL + "?limit=100", {
          method: "GET",
          headers: { authorization: "Bearer " + options.apiKey },
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new Error("Could not reach the email service.");
      }
      if (!response.ok) {
        throw new Error("The email service refused the broadcast list (status " + response.status + ").");
      }
      const body = (await response.json().catch(() => ({}))) as { data?: unknown };
      const rows = Array.isArray(body.data) ? body.data : [];
      return rows.flatMap((row): ResendBroadcastSummary[] => {
        if (typeof row !== "object" || row === null) return [];
        const r = row as Record<string, unknown>;
        if (typeof r["id"] !== "string" || typeof r["name"] !== "string") return [];
        return [{ id: r["id"], name: r["name"], status: typeof r["status"] === "string" ? r["status"] : "unknown" }];
      });
    },
    async createDraft(email) {
      const payload = {
        segment_id: options.audienceId,
        from: BROADCAST_FROM,
        reply_to: "hello@tracknutri.app",
        name: email.name,
        subject: email.subject,
        preview_text: email.preview,
        html: email.html,
        text: email.text,
      };
      let response = await request({ method: "POST", body: JSON.stringify(payload) });
      if (response.status === 422) {
        // Older/newer API shapes may not know preview_text; the preview is also the
        // hidden preheader inside the HTML, so retry once without that one field.
        const { preview_text: _preview, ...withoutPreview } = payload;
        void _preview;
        response = await request({ method: "POST", body: JSON.stringify(withoutPreview) });
      }
      if (!response.ok) {
        throw new Error("The email service refused the draft (status " + response.status + ").");
      }
      const body = (await response.json().catch(() => ({}))) as { id?: unknown };
      if (typeof body.id !== "string" || body.id === "") {
        throw new Error("The email service answered without a draft id.");
      }
      return { id: body.id };
    },
  };
}