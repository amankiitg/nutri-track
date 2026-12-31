import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildBroadcastDraft, createBroadcastDraft, parseEmailHeader } from "../tools/email/draft";

const REPO = process.cwd();
const HTML = readFileSync(join(REPO, "emails/new-year-2027.html"), "utf8");

describe("the email draft tool", () => {
  it("reads Subject and Preview from the generated HTML header", () => {
    expect(parseEmailHeader(HTML)).toEqual({
      subject: "Happy New Year from NutriTrack",
      preview: "A fresh start, still free.",
    });
  });

  it("refuses an HTML file with no header", () => {
    expect(() => parseEmailHeader("<html><body>hi</body></html>")).toThrow(/Subject/);
  });

  it("builds a draft for the audience with no send flag", () => {
    const draft = buildBroadcastDraft({ html: HTML, text: "plain", audienceId: "aud-1" });
    expect(draft["segment_id"]).toBe("aud-1");
    expect(draft["subject"]).toBe("Happy New Year from NutriTrack");
    expect(draft["html"]).toBe(HTML);
    expect(draft["text"]).toBe("plain");
    expect(draft).not.toHaveProperty("send");
  });

  it("posts to /broadcasts with the key in the header and reads the id", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const id = await createBroadcastDraft({
      apiKey: "re_test_key",
      draft: { segment_id: "aud-1", subject: "s" },
      fetchImpl: async (url, init) => {
        seen = { url, init };
        return new Response(JSON.stringify({ id: "draft_123" }), { status: 200 });
      },
    });
    expect(id).toEqual({ id: "draft_123" });
    expect(seen?.url).toBe("https://api.resend.com/broadcasts");
    expect(seen?.init.method).toBe("POST");
    expect((seen?.init.headers as Record<string, string>)["authorization"]).toBe("Bearer re_test_key");
  });

  it("never names the key in an error and never mentions a send endpoint", async () => {
    const key = "re_secret_should_not_escape";
    const failure = createBroadcastDraft({
      apiKey: key,
      draft: {},
      fetchImpl: async () => new Response("refused " + key, { status: 422 }),
    });
    await expect(failure).rejects.toThrow("status 422");
    await expect(failure).rejects.not.toThrow(key);

    const source = readFileSync(join(REPO, "tools/email/draft.ts"), "utf8");
    expect(source).not.toContain("/emails");
    expect(source).not.toContain("/send");
    expect(source).not.toContain(".send(");
  });
});