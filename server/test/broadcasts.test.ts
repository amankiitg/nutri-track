import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BROADCAST_FROM,
  createEmailStore,
  createResendBroadcastsClient,
  parseBroadcastHeader,
  type BroadcastEmail,
  type BroadcastsClient,
} from "../src/broadcasts";

const HTML = "<html><!--\n Name: new-year-2027\n Subject: Happy New Year from NutriTrack\n Preview: A fresh start, still free.\n Draft: true\n--></html>";

const EMAIL: BroadcastEmail = {
  name: "new-year-2027",
  subject: "Happy New Year from NutriTrack",
  preview: "A fresh start, still free.",
  draft: true,
  html: HTML,
  text: "plain",
};

describe("broadcast emails on disk", () => {
  it("lists the committed emails with name, subject, preview and draft from their headers", () => {
    const store = createEmailStore(join(process.cwd(), "..", "emails"));
    const list = store.list();
    const newYear = list.find((e) => e.name === "new-year-2027");
    expect(newYear).toEqual({
      name: "new-year-2027",
      subject: "Happy New Year from NutriTrack",
      preview: "A fresh start, still free.",
      draft: true,
    });
    const past = list.filter((e) => e.name !== "new-year-2027");
    expect(past.length).toBeGreaterThan(0);
    expect(past.every((e) => e.draft === false)).toBe(true);
  });

  it("refuses an email with no header and a name that is not a slug", () => {
    expect(() => parseBroadcastHeader("<html></html>")).toThrow(/Name/);
    expect(() => createEmailStore(join(process.cwd(), "..", "emails")).get("../secret")).toThrow();
  });
});

describe("the Resend broadcast draft client", () => {
  it("only ever talks to /broadcasts: no send or schedule path exists", () => {
    const source = readFileSync(join(process.cwd(), "src", "broadcasts.ts"), "utf8");
    for (const forbidden of ["/send", "/schedule", "send_at", "scheduled_at"]) {
      expect(source).not.toContain(forbidden);
    }
  });

  it("creates a draft with subject, preview text, HTML and plain text", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = createResendBroadcastsClient({
      apiKey: "re_key_not_logged",
      audienceId: "aud-1",
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ id: "draft_1" }), { status: 200 });
      },
    });
    expect(await client.createDraft(EMAIL)).toEqual({ id: "draft_1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.resend.com/broadcasts");
    expect(calls[0]?.init.method).toBe("POST");
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    expect(body["segment_id"]).toBe("aud-1");
    expect(body["from"]).toBe(BROADCAST_FROM);
    expect(body["name"]).toBe("new-year-2027");
    expect(body["subject"]).toBe(EMAIL.subject);
    expect(body["preview_text"]).toBe(EMAIL.preview);
    expect(body["html"]).toBe(EMAIL.html);
    expect(body["text"]).toBe(EMAIL.text);
    expect(body).not.toHaveProperty("send");
    expect(body).not.toHaveProperty("send_at");
    expect(body).not.toHaveProperty("scheduled_at");
  });

  it("updates the existing draft with PATCH /broadcasts/:id", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = createResendBroadcastsClient({
      apiKey: "k",
      audienceId: "a",
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return new Response("{}", { status: 200 });
      },
    });
    await client.updateDraft("draft_1", EMAIL);
    expect(calls[0]?.url).toBe("https://api.resend.com/broadcasts/draft_1");
    expect(calls[0]?.init.method).toBe("PATCH");
  });

  it("retries without preview_text when the API refuses that field", async () => {
    let posts = 0;
    const client = createResendBroadcastsClient({
      apiKey: "k",
      audienceId: "a",
      fetchImpl: async () => {
        posts += 1;
        if (posts === 1) return new Response("{}", { status: 422 });
        return new Response(JSON.stringify({ id: "draft_2" }), { status: 200 });
      },
    });
    expect(await client.createDraft(EMAIL)).toEqual({ id: "draft_2" });
    expect(posts).toBe(2);
  });

  it("lists existing broadcasts and never names the key in an error", async () => {
    const client = createResendBroadcastsClient({
      apiKey: "re_secret_never_printed",
      audienceId: "a",
      fetchImpl: async () =>
        new Response(JSON.stringify({ data: [{ id: "b1", name: "new-year-2027", status: "draft" }] }), {
          status: 200,
        }),
    });
    expect(await client.list()).toEqual([{ id: "b1", name: "new-year-2027", status: "draft" }]);

    const failing: BroadcastsClient = createResendBroadcastsClient({
      apiKey: "re_secret_never_printed",
      audienceId: "a",
      fetchImpl: async () => new Response("refused", { status: 500 }),
    });
    await expect(failing.createDraft(EMAIL)).rejects.toThrow("status 500");
    await expect(failing.createDraft(EMAIL)).rejects.not.toThrow("re_secret_never_printed");
  });
});
