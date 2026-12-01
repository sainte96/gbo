// Exercises the endpoint end to end with a stubbed Gemini, so it runs without an API key.
// Usage: npm run smoke
import assert from "node:assert/strict";
import { POST, GET, detectMimeType, extractOutputText } from "../api/transcribe.ts";

process.env.ACCESS_TOKENS = "dara:test-token,tobi:other-token";
process.env.GEMINI_API_KEY = "fake-key";

const oggBytes = new Uint8Array([...new TextEncoder().encode("OggS"), 0, 2, 0, 0, 0, 0]);
let lastGeminiBody: Record<string, unknown> | null = null;
let geminiReply: () => Response = () =>
  Response.json({
    outputs: [
      {
        type: "text",
        text: JSON.stringify({
          transcript: "Abeg, ṣé o ti dé ilé? I'm coming now now.",
          english: "Please, have you got home? I'm coming right away.",
          languages: ["pidgin", "yoruba", "english"],
        }),
      },
    ],
  });

globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
  lastGeminiBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
  return geminiReply();
}) as typeof fetch;

const call = (opts: { token?: string; body?: Uint8Array<ArrayBuffer>; query?: string }) =>
  POST(
    new Request(`https://gbo.test/api/transcribe${opts.query ?? "?format=text"}`, {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body ?? oggBytes,
    }),
  );

const results: string[] = [];
async function check(name: string, fn: () => Promise<void> | void) {
  await fn();
  results.push(`ok  ${name}`);
}

await check("GET health check", async () => {
  assert.equal(GET().status, 200);
});

await check("rejects a missing key", async () => {
  const res = await call({});
  assert.equal(res.status, 401);
  assert.match(await res.text(), /key isn't recognised/);
});

await check("rejects a wrong key", async () => {
  assert.equal((await call({ token: "nope" })).status, 401);
});

await check("rejects empty audio", async () => {
  const res = await call({ token: "test-token", body: new Uint8Array() });
  assert.equal(res.status, 400);
});

await check("rejects non-audio files", async () => {
  const res = await call({ token: "test-token", body: new TextEncoder().encode("<html>") });
  assert.equal(res.status, 415);
});

await check("rejects unknown model override", async () => {
  const res = await call({ token: "test-token", query: "?format=text&model=gpt-9" });
  assert.equal(res.status, 400);
});

await check("transcribes an Ogg voice note as readable text", async () => {
  const res = await call({ token: "test-token" });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /ṣé o ti dé ilé/);
  assert.match(body, /In English:\nPlease, have you got home/);

  const input = lastGeminiBody?.input as Array<Record<string, unknown>>;
  assert.equal(lastGeminiBody?.model, "gemini-3.5-flash-lite");
  assert.equal(input[1]?.mime_type, "audio/ogg");
  assert.equal(input[1]?.data, Buffer.from(oggBytes).toString("base64"));
});

await check("returns JSON by default, with model override", async () => {
  const res = await call({ token: "other-token", query: "?model=gemini-3.8-flash" });
  const json = (await res.json()) as Record<string, unknown>;
  assert.equal(json.model, "gemini-3.8-flash");
  assert.deepEqual(json.languages, ["pidgin", "yoruba", "english"]);
  assert.deepEqual(lastGeminiBody?.generation_config, { temperature: 0, thinking_level: "low", thinking_summaries: "none" });
});

await check("English-only notes skip the translation block", async () => {
  geminiReply = () =>
    Response.json({ output_text: JSON.stringify({ transcript: "How far?", english: "How are you?", languages: ["english"] }) });
  assert.equal(await (await call({ token: "test-token" })).text(), "How far?\n");
});

await check("Gemini rate limit becomes a friendly message", async () => {
  geminiReply = () => Response.json({ error: { message: "quota" } }, { status: 429 });
  const res = await call({ token: "test-token" });
  assert.equal(res.status, 503);
  assert.match(await res.text(), /busy right now/);
});

await check("overloaded default model falls back to Flash-Lite", async () => {
  process.env.GEMINI_MODEL = "gemini-3.8-flash";
  const asked: unknown[] = [];
  geminiReply = () => {
    asked.push(lastGeminiBody?.model);
    return lastGeminiBody?.model === "gemini-3.8-flash"
      ? Response.json({ error: { message: "high demand" } }, { status: 503 })
      : Response.json({ output_text: JSON.stringify({ transcript: "Ẹ kú àárọ̀", english: "Good morning", languages: ["yoruba"] }) });
  };
  const json = (await (await call({ token: "test-token", query: "" })).json()) as Record<string, unknown>;
  assert.deepEqual(asked, ["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
  assert.equal(json.model, "gemini-3.5-flash-lite");
  assert.equal(json.transcript, "Ẹ kú àárọ̀");
});

await check("explicit ?model= never falls back", async () => {
  geminiReply = () => Response.json({ error: { message: "high demand" } }, { status: 503 });
  const res = await call({ token: "test-token", query: "?model=gemini-3.8-flash" });
  assert.equal(res.status, 503);
  delete process.env.GEMINI_MODEL;
});

await check("malformed Gemini JSON becomes a 502", async () => {
  geminiReply = () => Response.json({ output_text: "not json" });
  assert.equal((await call({ token: "test-token" })).status, 502);
});

await check("detects m4a and mp3 from bytes", () => {
  assert.equal(detectMimeType(null, new Uint8Array([0, 0, 0, 0x20, ...new TextEncoder().encode("ftypM4A ")])), "audio/m4a");
  assert.equal(detectMimeType(null, new TextEncoder().encode("ID3\x04")), "audio/mp3");
  assert.equal(extractOutputText({ outputs: [{ content: [{ text: "a" }, { text: "b" }] }] }), "ab");
  // The real shape Gemini returned in production on 2026-11-28.
  assert.equal(
    extractOutputText({
      object: "interaction",
      status: "completed",
      steps: [
        { type: "thought", signature: "abc" },
        { type: "model_output", content: [{ type: "text", text: '{"transcript":"x"}' }] },
      ],
    }),
    '{"transcript":"x"}',
  );
});

console.log(results.join("\n"));
