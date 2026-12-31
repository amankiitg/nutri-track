/**
 * Creates a Resend broadcast DRAFT from `emails/<name>.html` and `.txt`.
 *
 * Never sends: the only Resend endpoint in this file is `POST /broadcasts`, which
 * creates a draft. Sending is a separate, later action taken by hand in Resend.
 * The API key is read from the environment, is never printed or logged, and is
 * not named in any error message.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const FROM = "Aman at NutriTrack <hello@tracknutri.app>";
export const REPLY_TO = "hello@tracknutri.app";
const BROADCASTS_URL = "https://api.resend.com/broadcasts";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface EmailHeader {
  subject: string;
  preview: string;
}

/** Reads Subject and Preview from the generated-file comment at the top of the HTML. */
export function parseEmailHeader(html: string): EmailHeader {
  const subject = html.match(/^\s*Subject:\s*(.+)$/m)?.[1]?.trim();
  const preview = html.match(/^\s*Preview:\s*(.+)$/m)?.[1]?.trim();
  if (subject === undefined || subject === "" || preview === undefined || preview === "") {
    throw new Error("The HTML file header needs both Subject: and Preview: lines.");
  }
  return { subject, preview };
}

export interface DraftInput {
  html: string;
  text: string;
  audienceId: string;
}

/** The JSON body for Resend's create-broadcast call. There is no send step in it. */
export function buildBroadcastDraft({ html, text, audienceId }: DraftInput): Record<string, unknown> {
  const { subject, preview } = parseEmailHeader(html);
  // Resend has no separate preview field on broadcasts: the preview is the hidden
  // preheader rendered into the HTML by renderEmail. Check it is actually there.
  if (!html.includes(preview)) {
    throw new Error("The HTML preheader does not carry the header preview.");
  }
  return {
    segment_id: audienceId,
    from: FROM,
    reply_to: REPLY_TO,
    subject,
    html,
    text,
  };
}

export async function createBroadcastDraft(input: {
  apiKey: string;
  draft: Record<string, unknown>;
  fetchImpl?: FetchLike;
}): Promise<{ id: string }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(BROADCASTS_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + input.apiKey,
      },
      body: JSON.stringify(input.draft),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new Error("Could not reach the email service.");
  }
  if (!response.ok) {
    throw new Error("The email service refused the draft (status " + response.status + ").");
  }
  const body = (await response.json().catch(() => ({}))) as { id?: unknown };
  if (typeof body.id !== "string" || body.id === "") {
    throw new Error("The email service answered without a draft id.");
  }
  return { id: body.id };
}

class MissingEnvError extends Error {}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new MissingEnvError(`${name} is not set. Add it to .env at the repo root.`);
  }
  return value.trim();
}

export async function runDraft(name: string, fetchImpl: FetchLike = fetch): Promise<{ id: string }> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error("Usage: npm run email:draft -- <name> (letters, digits and hyphens).");
  }
  const repo = process.cwd();
  const envPath = join(repo, ".env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
  const apiKey = required("RESEND_API_KEY");
  const audienceId = required("RESEND_AUDIENCE_ID");
  const html = readFileSync(join(repo, "emails", name + ".html"), "utf8");
  const text = readFileSync(join(repo, "emails", name + ".txt"), "utf8");
  const draft = buildBroadcastDraft({ html, text, audienceId });
  return createBroadcastDraft({ apiKey, draft, fetchImpl });
}

if (process.env["VITEST"] === undefined && process.argv[1]?.endsWith("draft-email.mjs")) {
  const name = process.argv[2];
  if (name === undefined) {
    console.error("Usage: npm run email:draft -- <name>");
    process.exit(1);
  }
  runDraft(name)
    .then(({ id }) => console.log("Draft created: " + id))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : "Draft failed.");
      process.exit(1);
    });
}