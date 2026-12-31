/**
 * The startup draft pass. When parse-meal boots (Render redeploys on every merge to
 * main), it syncs the contacts once, then walks every email with Draft: true in its
 * header and makes sure Resend has one draft for it with the current content.
 *
 * Idempotent through public.broadcast_drafts: a row holds the email's content hash
 * and its Resend draft id. Unchanged content is skipped; changed content updates the
 * same draft; a missing row (or a draft that disappeared) creates one. There is no
 * send or schedule path anywhere in this file, and neither the API key nor the HTML
 * is ever logged.
 */
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { log as writeLog } from "./log";
import type { EmailSyncResult } from "./email-sync";
import type { BroadcastEmail, BroadcastEmailStore, BroadcastsClient } from "./broadcasts";

export interface BroadcastDraftState {
  contentHash: string;
  resendDraftId: string;
}

export interface BroadcastDraftStore {
  get(name: string): Promise<BroadcastDraftState | null>;
  record(name: string, contentHash: string, resendDraftId: string): Promise<void>;
}

export function createBroadcastDraftStore(
  client: SupabaseClient,
  secret: string | undefined,
): BroadcastDraftStore {
  function fail(operation: string): never {
    writeLog("error", "broadcast draft store call failed", { operation });
    throw new Error("The broadcast draft store could not be reached.");
  }
  return {
    async get(name) {
      const { data, error } = await client.rpc("broadcast_draft_get", {
        p_secret: secret ?? "",
        p_name: name,
      });
      if (error) fail("broadcast_draft_get");
      const rows = Array.isArray(data) ? data : data === null ? [] : [data];
      const row = rows[0] as { content_hash?: unknown; resend_draft_id?: unknown } | undefined;
      if (row === undefined) return null;
      if (typeof row.content_hash !== "string" || typeof row.resend_draft_id !== "string") {
        fail("broadcast_draft_get shape");
      }
      return { contentHash: row.content_hash, resendDraftId: row.resend_draft_id };
    },
    async record(name, contentHash, resendDraftId) {
      const { error } = await client.rpc("broadcast_draft_record", {
        p_secret: secret ?? "",
        p_name: name,
        p_content_hash: contentHash,
        p_resend_draft_id: resendDraftId,
      });
      if (error) fail("broadcast_draft_record");
    },
  };
}

export function contentHash(email: BroadcastEmail): string {
  return createHash("sha256").update(email.html).update("\n---\n").update(email.text).digest("hex");
}

export interface AutoDraftOptions {
  emails: BroadcastEmailStore;
  broadcasts: BroadcastsClient | null;
  drafts: BroadcastDraftStore | null;
  sync: (() => Promise<EmailSyncResult>) | null;
  log?: (level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) => void;
}

export interface AutoDraftResult {
  created: string[];
  updated: string[];
  skipped: string[];
  failed: string[];
  syncedContacts: number | null;
}

export async function autoDraftBroadcasts(options: AutoDraftOptions): Promise<AutoDraftResult> {
  const log = options.log ?? writeLog;
  const result: AutoDraftResult = {
    created: [],
    updated: [],
    skipped: [],
    failed: [],
    syncedContacts: null,
  };

  let eligible: ReturnType<BroadcastEmailStore["list"]>;
  try {
    eligible = options.emails.list().filter((email) => email.draft);
  } catch (error) {
    log("error", "broadcast draft scan failed", {
      reason: error instanceof Error ? error.message : "unknown",
    });
    return result;
  }
  if (eligible.length === 0) return result;

  if (options.broadcasts === null || options.drafts === null) {
    log("warn", "broadcast drafts skipped: RESEND_CONTACTS_API_KEY (or RESEND_API_KEY) and RESEND_AUDIENCE_ID are needed", {});
    return result;
  }
  const broadcasts = options.broadcasts;
  const drafts = options.drafts;

  // One contact sync per boot, before the drafts, so the audience is current.
  if (options.sync !== null) {
    try {
      const synced = await options.sync();
      result.syncedContacts = synced.checked;
      log("info", "mailing list synced at startup", {
        checked: synced.checked,
        added: synced.added,
        already: synced.alreadyUpToDate,
        names: synced.namesUpdated,
        failed: synced.failed,
        excluded: synced.excluded,
        unsubscribed: synced.unsubscribed,
      });
    } catch {
      log("error", "mailing list sync failed at startup; continuing with drafts", {});
    }
  }

  let existing: Awaited<ReturnType<BroadcastsClient["list"]>> = [];
  let listOk = true;
  try {
    existing = await broadcasts.list();
  } catch {
    listOk = false;
    log("warn", "could not list existing broadcasts; relying on the recorded draft ids", {});
  }

  for (const header of eligible) {
    const name = header.name;
    try {
      const email = options.emails.get(name);
      const hash = contentHash(email);
      let state: BroadcastDraftState | null = null;
      try {
        state = await drafts.get(name);
      } catch {
        // The state table can be unreachable (for example before its migration is
        // applied). The Resend list still keeps this idempotent, so carry on.
        log("warn", "broadcast draft state unavailable; using the Resend list", { name });
      }
      if (state === null && !listOk) {
        throw new Error("No draft state and no broadcast list; skipping to avoid a duplicate.");
      }
      if (state !== null && state.contentHash === hash && existing.some((b) => b.id === state.resendDraftId)) {
        result.skipped.push(name);
        log("info", "broadcast draft unchanged, skipped", { name });
        continue;
      }

      const matching = existing.find((b) => b.name === name && b.status === "draft");
      let id = matching?.id ?? state?.resendDraftId ?? null;
      let action: "created" | "updated";
      if (id !== null) {
        try {
          await broadcasts.updateDraft(id, email);
          action = "updated";
        } catch {
          // The recorded draft may have been deleted or sent in Resend. Adopt a
          // same-named draft if one is there, otherwise create one, never two.
          const found = (await broadcasts.list()).find((b) => b.name === name && b.status === "draft");
          if (found !== undefined && found.id !== id) {
            await broadcasts.updateDraft(found.id, email);
            id = found.id;
            action = "updated";
          } else if (found === undefined) {
            id = (await broadcasts.createDraft(email)).id;
            action = "created";
          } else {
            throw new Error("update failed");
          }
        }
      } else {
        id = (await broadcasts.createDraft(email)).id;
        action = "created";
      }

      try {
        await drafts.record(name, hash, id);
      } catch {
        log("warn", "could not record the broadcast draft hash", { name });
      }
      result[action].push(name);
      log(action === "created" ? "info" : "info", "broadcast draft " + action, { name });
    } catch (error) {
      result.failed.push(name);
      log("error", "broadcast draft failed", {
        name,
        reason: error instanceof Error ? error.message : "unknown",
      });
    }
  }
  return result;
}
