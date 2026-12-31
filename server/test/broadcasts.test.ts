import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BROADCAST_FROM,
  createEmailStore,
  createResendBroadcastsClient,
  parseBroadcastHeader,
  type BroadcastsClient,
  type BroadcastEmail,
} from "../src/broadcasts";

const EMAIL: BroadcastEmail = {
  name: "new-year-2027",
  subject: "Happy New Year from NutriTrack",
  preview: "A fresh start, still free.",
  html: "<html><!--\n Subject: Happy New Year from NutriTrack\n Preview: A fresh start, still free.\n--></html>",
  text: "plain",
};

describe("broadcast emails on disk", () => {
  it("lists the committed emails with subject and preview from their headers", () => {
    const store = createEmailStore(join(process.cwd(), "..", "emails"));
    const list = store.list();
    expect(list.map((e) => e.name)).toContain("new-year-2027");
    const newYear = list.find((e) => e.name === "new-year-2027");
    expect(newYear?.subject).toBe("Happy New Year from NutriTrack");
    expect(newYear?.preview).toBe("A fresh start, still free.");
  });

  it("refuses an email with no header and a name that is not a slug", () => {
    expect(() => parseBroadcastHeader("<html></html>")).toThrow(/Subject/);
    expect(() => createEmailStore(join(process.cwd(), "..", "emails")).get("../secret")).toThrow();
  });
});

describe("the Resend broadcast draft client", () => {
  it("only ever talks to /broadcasts: no send or schedule path exists", () => {
    const source = readFileSync(join(process.cwd(), "src", "broadcasts.ts"), "utf8");
    expect(source).not.toContain("/send");
    expect(source).not.toContain("/schedule");
    expect(source).not.toContain("send_at");
    expect(source).not.toContain("scheduled_at");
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
    const created = await client.createDraft(EMAIL);
    expect(created).toEqual({ id: "draft_1" });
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
    // No field that could send or schedule.
    expect(body).not.toHaveProperty("send");
    expect(body).not.toHaveProperty("send_at");
    expect(body).not.toHaveProperty("scheduled_at");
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
