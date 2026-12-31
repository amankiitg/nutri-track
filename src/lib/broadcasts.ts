/**
 * The admin Broadcasts card: the emails in emails/ and a button that creates a Resend
 * draft for one of them. Drafts only; nothing here sends or schedules an email.
 */
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { parseMealUrl } from "@/lib/capture";

const listShape = z.object({
  resendUrl: z.string(),
  emails: z.array(
    z.object({
      name: z.string(),
      subject: z.string(),
      preview: z.string(),
      existingDraftId: z.string().nullable(),
    }),
  ),
});

export interface BroadcastListItem {
  name: string;
  subject: string;
  preview: string;
  existingDraftId: string | null;
}

export interface BroadcastList {
  resendUrl: string;
  emails: BroadcastListItem[];
}

const draftShape = z.object({ id: z.string(), name: z.string(), url: z.string() });

export interface BroadcastDraftResult {
  id: string;
  name: string;
  url: string;
}

async function tokenOrThrow(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token === undefined || token === "") throw new Error("Sign in again to manage broadcasts.");
  return token;
}

function serverMessage(body: unknown, fallback: string): string {
  const message =
    typeof body === "object" && body !== null && "error" in body
      ? (body as { error?: { message?: unknown } }).error?.message
      : undefined;
  return typeof message === "string" ? message : fallback;
}

export async function fetchBroadcasts(): Promise<BroadcastList> {
  const token = await tokenOrThrow();
  const response = await fetch(new URL("broadcasts", parseMealUrl()).toString(), {
    headers: { authorization: `Bearer ${token}` },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(serverMessage(body, "Could not load the broadcasts."));
  const parsed = listShape.safeParse(body);
  if (!parsed.success) throw new Error("The broadcasts came back in an unexpected shape.");
  return parsed.data;
}

export async function createBroadcastDraft(name: string): Promise<BroadcastDraftResult> {
  const token = await tokenOrThrow();
  const response = await fetch(new URL("broadcasts/draft", parseMealUrl()).toString(), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(serverMessage(body, "Could not create the draft."));
  const parsed = draftShape.safeParse(body);
  if (!parsed.success) throw new Error("The draft came back in an unexpected shape.");
  return parsed.data;
}
