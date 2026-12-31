import { describe, expect, it } from "vitest";
import {
  autoDraftBroadcasts,
  contentHash,
  type BroadcastDraftStore,
  type BroadcastDraftState,
} from "../src/broadcast-drafts";
import type { BroadcastEmail, BroadcastEmailStore, BroadcastsClient, ResendBroadcastSummary } from "../src/broadcasts";
import type { EmailSyncResult } from "../src/email-sync";

const EMAIL: BroadcastEmail = {
  name: "new-year-2027",
  subject: "Happy New Year from NutriTrack",
  preview: "A fresh start, still free.",
  draft: true,
  html: "<html>v1</html>",
  text: "plain v1",
};

function storeWith(email: BroadcastEmail): BroadcastEmailStore {
  return {
    list: () => [
      { name: email.name, subject: email.subject, preview: email.preview, draft: email.draft },
      { name: "diwali-2026", subject: "s", preview: "p", draft: false },
    ],
    get: (name) => {
      if (name !== email.name) throw new Error("unknown");
      return email;
    },
  };
}

function fakeResend(existing: ResendBroadcastSummary[] = []) {
  const calls: string[] = [];
  const client: BroadcastsClient = {
    async list() {
      return existing;
    },
    async createDraft(email) {
      calls.push("create:" + email.name);
      return { id: "draft-new" };
    },
    async updateDraft(id, email) {
      calls.push("update:" + id + ":" + email.name);
    },
  };
  return { client, calls };
}

function fakeDrafts(initial: BroadcastDraftState | null = null) {
  let state = initial;
  const recorded: Array<{ name: string; hash: string; id: string }> = [];
  const store: BroadcastDraftStore = {
    async get() {
      return state;
    },
    async record(name, hash, id) {
      state = { contentHash: hash, resendDraftId: id };
      recorded.push({ name, hash, id });
    },
  };
  return { store, recorded };
}

const SYNCED: EmailSyncResult = {
  checked: 12,
  added: 1,
  alreadyUpToDate: 11,
  namesUpdated: 0,
  failed: 0,
  firstError: null,
  excluded: 5,
  unsubscribed: 1,
};

describe("the startup broadcast draft pass", () => {
  it("syncs the contacts once and creates a draft for draft: true emails only", async () => {
    const resend = fakeResend();
    const drafts = fakeDrafts();
    let syncs = 0;
    const result = await autoDraftBroadcasts({
      emails: storeWith(EMAIL),
      broadcasts: resend.client,
      drafts: drafts.store,
      sync: async () => {
        syncs += 1;
        return SYNCED;
      },
      log: () => {},
    });
    expect(syncs).toBe(1);
    expect(resend.calls).toEqual(["create:new-year-2027"]);
    expect(result.created).toEqual(["new-year-2027"]);
    expect(result.syncedContacts).toBe(12);
    expect(drafts.recorded[0]).toMatchObject({ name: "new-year-2027", id: "draft-new" });
  });

  it("skips an unchanged email by the recorded content hash", async () => {
    const resend = fakeResend([{ id: "draft-old", name: "new-year-2027", status: "draft" }]);
    const drafts = fakeDrafts({ contentHash: contentHash(EMAIL), resendDraftId: "draft-old" });
    const result = await autoDraftBroadcasts({
      emails: storeWith(EMAIL),
      broadcasts: resend.client,
      drafts: drafts.store,
      sync: async () => SYNCED,
      log: () => {},
    });
    expect(resend.calls).toEqual([]);
    expect(result.skipped).toEqual(["new-year-2027"]);
  });

  it("updates the existing draft when the content hash changes", async () => {
    const resend = fakeResend([{ id: "draft-old", name: "new-year-2027", status: "draft" }]);
    const drafts = fakeDrafts({ contentHash: "stale-hash", resendDraftId: "draft-old" });
    const result = await autoDraftBroadcasts({
      emails: storeWith(EMAIL),
      broadcasts: resend.client,
      drafts: drafts.store,
      sync: async () => SYNCED,
      log: () => {},
    });
    expect(resend.calls).toEqual(["update:draft-old:new-year-2027"]);
    expect(result.updated).toEqual(["new-year-2027"]);
    expect(drafts.recorded[0]?.hash).toBe(contentHash(EMAIL));
  });

  it("logs a failure and still returns without throwing", async () => {
    const logs: string[] = [];
    const failing: BroadcastsClient = {
      async list() {
        throw new Error("Resend down");
      },
      async createDraft() {
        throw new Error("Resend down");
      },
      async updateDraft() {
        throw new Error("Resend down");
      },
    };
    const result = await autoDraftBroadcasts({
      emails: storeWith(EMAIL),
      broadcasts: failing,
      drafts: fakeDrafts().store,
      sync: async () => {
        throw new Error("sync down");
      },
      log: (_level, event) => logs.push(event),
    });
    expect(result.failed).toEqual(["new-year-2027"]);
    expect(logs).toContain("mailing list sync failed at startup; continuing with drafts");
    expect(logs).toContain("broadcast draft failed");
  });

  it("does nothing when no email is marked draft: true", async () => {
    const resend = fakeResend();
    const result = await autoDraftBroadcasts({
      emails: storeWith({ ...EMAIL, draft: false }),
      broadcasts: resend.client,
      drafts: fakeDrafts().store,
      sync: async () => SYNCED,
      log: () => {},
    });
    expect(resend.calls).toEqual([]);
    expect(result).toEqual({ created: [], updated: [], skipped: [], failed: [], syncedContacts: null });
  });
});
