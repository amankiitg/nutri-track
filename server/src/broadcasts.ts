/**
 * Broadcast emails and the Resend broadcast DRAFT client.
 *
 * The emails are the committed files in `emails/` (rendered by tools/email/render.ts).
 * Each rendered HTML carries a header: Name, Subject, Preview, Draft. Only emails with
 * Draft: true are drafted automatically at startup. Creating a draft calls
 * `POST /broadcasts`, updating one calls `PATCH /broadcasts/:id`: there is no send or
 * schedule path in this file, and the API key is never logged or put in an error.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export const BROADCAST_FROM = "Aman at NutriTrack <hello@tracknutri.app>";
const BROADCASTS_URL = "https://api.resend.com/broadcasts";

export interface BroadcastEmailHeader {
  name: string;
  subject: string;
  preview: string;
  draft: boolean;
}

export interface BroadcastEmail extends BroadcastEmailHeader {
  html: string;
  text: string;
}

/** A directory of broadcast emails. Production reads `emails/`; tests pass a fake. */
export interface BroadcastEmailStore {
  list(): BroadcastEmailHeader[];
  get(name: string): BroadcastEmail;
}

/** Reads Name, Subject, Preview and Draft from the generated-file comment in the HTML. */
export function parseBroadcastHeader(html: string): BroadcastEmailHeader {
  const read = (label: string): string | undefined =>
    html.match(new RegExp("^\\s*" + label + ":\\s*(.+)$", "m"))?.[1]?.trim();
  const name = read("Name");
  const subject = read("Subject");
  const preview = read("Preview");
  const draftRaw = read("Draft");
  if (!name || !subject || !preview || (draftRaw !== "true" && draftRaw !== "false")) {
    throw new Error("This email's HTML needs Name, Subject, Preview and Draft (true or false) headers.");
  }
  return { name, subject, preview, draft: draftRaw === "true" };
}

export const BROADCAST_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Where `emails/` is: locally, or dist/emails copied at build for the deployed service. */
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
  function header(name: string): BroadcastEmailHeader {
    const header = parseBroadcastHeader(file(name).html);
    if (header.name !== name) {
      throw new Error("The header name does not match the file name for " + name + ".");
    }
    return header;
  }
  return {
    list() {
      if (dir === null) return [];
      return readdirSync(dir)
        .filter((entry) => entry.endsWith(".html"))
        .map((entry) => entry.slice(0, -5))
        .filter((name) => BROADCAST_NAME.test(name) && existsSync(join(dir, name + ".txt")))
        .sort()
        .map(header);
    },
    get(name) {
      return { ...header(name), ...file(name) };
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
  updateDraft(id: string, email: BroadcastEmail): Promise<void>;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export function createResendBroadcastsClient(options: {
  apiKey: string;
  audienceId: string;
  fetchImpl?: FetchLike;
}): BroadcastsClient {
  const fetchImpl = options.fetchImpl ?? fetch;

  function payload(email: BroadcastEmail): Record<string, string> {
    return {
      segment_id: options.audienceId,
      from: BROADCAST_FROM,
      reply_to: "hello@tracknutri.app",
      name: email.name,
      subject: email.subject,
      preview_text: email.preview,
      html: email.html,
      text: email.text,
    };
  }

  async function callApi(payloadBody: Record<string, string>, url: string, method: "POST" | "PATCH"): Promise<Response> {
    try {
      return await fetchImpl(url, {
        method,
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + options.apiKey,
        },
        body: JSON.stringify(payloadBody),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error("Could not reach the email service.");
    }
  }

  /** Preview text is also inside the HTML preheader; retry once without it on 422. */
  async function request(url: string, method: "POST" | "PATCH", email: BroadcastEmail): Promise<Response> {
    const body = payload(email);
    let response = await callApi(body, url, method);
    if (response.status === 422) {
      const { preview_text: _preview, ...withoutPreview } = body;
      void _preview;
      response = await callApi(withoutPreview, url, method);
    }
    return response;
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
      const response = await request(BROADCASTS_URL, "POST", email);
      if (!response.ok) {
        throw new Error("The email service refused the draft (status " + response.status + ").");
      }
      const body = (await response.json().catch(() => ({}))) as { id?: unknown };
      if (typeof body.id !== "string" || body.id === "") {
        throw new Error("The email service answered without a draft id.");
      }
      return { id: body.id };
    },
    async updateDraft(id, email) {
      const response = await request(BROADCASTS_URL + "/" + encodeURIComponent(id), "PATCH", email);
      if (!response.ok) {
        throw new Error("The email service refused the draft update (status " + response.status + ").");
      }
    },
  };
}
