// Gbọ́ — transcribes WhatsApp voice notes (Yoruba-accented English, Yoruba, Pidgin, and
// any mix of them) with Gemini. The iOS Shortcut POSTs the raw audio file here.
//
// Kept as a single file with no relative imports so it runs unchanged on Vercel and
// directly under Node's type stripping (see scripts/smoke.ts).

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const GEMINI_API_REVISION = "2026-05-20";

// Models the ?model= override may pick, with the lowest thinking level each supports.
// Lower thinking = faster replies; transcription doesn't benefit from long reasoning.
const MODELS = {
  "gemini-3.5-flash-lite": "minimal",
  "gemini-3.6-flash": "minimal",
  "gemini-3.8-flash": "low",
} as const satisfies Record<string, "minimal" | "low">;
type ModelId = keyof typeof MODELS;
const DEFAULT_MODEL: ModelId = "gemini-3.5-flash-lite";

// Vercel rejects bodies over 4.5 MB. A WhatsApp voice note is ~16 kbps Opus,
// so 4 MB is roughly half an hour of audio.
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

const PROMPT = `You are transcribing a WhatsApp voice note from Nigeria. The speaker most likely has a Yoruba accent and may switch freely between English, Yoruba and Nigerian Pidgin, sometimes inside one sentence.

Transcript rules:
- Write exactly what was said, in the language it was said in. Do not translate inside the transcript.
- Write Yoruba in standard orthography with tone marks and underdots (ẹ, ọ, ṣ, à, á, è, é, ì, í, ò, ó, ù, ú, ń). Example: "Ṣé o ti dé ilé?"
- Write Pidgin with common Nigerian spellings: abeg, dey, wetin, na, sha, oya, wahala, abi, sef, shey, comot.
- Keep Nigerian English as spoken ("I'm coming now now", "on the light", "how far?"). Do not rewrite it into British or American English.
- Keep discourse particles: o, ni, sha, ke, now, abi, ehn.
- Spell Yoruba names and places with diacritics when you are confident (Adébáyọ̀, Ọlá, Ìbàdàn, Ògbómọ̀ṣọ́).
- Leave out filler sounds such as "um" and "eh" unless they carry meaning.
- If a stretch cannot be made out, write [unclear]. Never guess at words you could not hear, and never invent speech for silence or background noise.

English rules:
- Give a natural English version of the whole message that a non-Yoruba speaker would understand. Keep names, tone and intent. If the note was entirely in English, lightly clean up the transcript (punctuation, false starts) without changing the meaning.

languages: list every language actually spoken, from: english, yoruba, pidgin, other.`;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    transcript: { type: "string" },
    english: { type: "string" },
    languages: {
      type: "array",
      items: { type: "string", enum: ["english", "yoruba", "pidgin", "other"] },
    },
  },
  required: ["transcript", "english", "languages"],
} as const;

type Language = "english" | "yoruba" | "pidgin" | "other";
type Transcription = { transcript: string; english: string; languages: Language[] };

class HttpError extends Error {
  readonly status: number;
  // Upstream detail for the JSON response (used by the eval script); never shown in the Shortcut.
  readonly detail: string | undefined;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function GET(): Response {
  return new Response("Gbọ́ is running. Share a voice note to the shortcut to transcribe it.\n", {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const asText = url.searchParams.get("format") === "text";

  try {
    const user = authenticate(request);
    const model = pickModel(url.searchParams.get("model"));

    const audio = new Uint8Array(await request.arrayBuffer());
    if (audio.byteLength === 0) {
      throw new HttpError(
        400,
        "No audio arrived. In WhatsApp, long-press the voice note, tap Forward, then the Share icon, and pick Gbọ́.",
      );
    }
    if (audio.byteLength > MAX_AUDIO_BYTES) {
      throw new HttpError(413, "That voice note is too long. Gbọ́ handles notes up to about 30 minutes.");
    }
    const mimeType = detectMimeType(request.headers.get("content-type"), audio);

    const started = Date.now();
    // Bigger models get overloaded or slow at times. Unless a model was asked for explicitly
    // (the eval script does, to measure each one honestly), fall back to Flash-Lite, which
    // answers in ~2s, so a friend never stares at an error for Google's busy periods.
    const canFallBack = !url.searchParams.has("model") && model !== DEFAULT_MODEL;
    let used: ModelId = model;
    let result: Transcription;
    try {
      result = await transcribe(audio, mimeType, model, canFallBack ? 25_000 : 45_000);
    } catch (error) {
      const transient = error instanceof HttpError && (error.status === 503 || error.status === 504);
      if (!canFallBack || !transient) throw error;
      used = DEFAULT_MODEL;
      result = await transcribe(audio, mimeType, used, 25_000);
    }
    // Log who and how long, never the audio or the words.
    console.info(
      JSON.stringify({ user, model: used, bytes: audio.byteLength, ms: Date.now() - started, languages: result.languages }),
    );

    return asText ? text(formatForReading(result)) : Response.json({ ...result, model: used });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message =
      error instanceof HttpError ? error.message : "Gbọ́ hit an unexpected error. Try again, and tell Dara if it keeps happening.";
    if (!(error instanceof HttpError)) console.error(error);
    const detail = error instanceof HttpError ? error.detail : undefined;
    return asText ? text(message, status) : Response.json({ error: message, detail }, { status });
  }
}

// ACCESS_TOKENS looks like "dara:abc123,tobi:def456" so each friend can be revoked on their own.
function authenticate(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  const entries = (process.env.ACCESS_TOKENS ?? "")
    .split(",")
    .map((entry) => entry.trim().split(":"))
    .filter((parts): parts is [string, string] => parts.length === 2 && parts[1] !== "");

  const match = entries.find(([, secret]) => secret === token);
  if (!token || !match) {
    throw new HttpError(401, "This shortcut's key isn't recognised. Ask Dara for a new one and paste it into the shortcut.");
  }
  return match[0];
}

function pickModel(requested: string | null): ModelId {
  const fallback = (process.env.GEMINI_MODEL ?? DEFAULT_MODEL) as string;
  const id = requested ?? fallback;
  if (!(id in MODELS)) throw new HttpError(400, `Unknown model "${id}". Use one of: ${Object.keys(MODELS).join(", ")}.`);
  return id as ModelId;
}

// Shortcuts often sends files as application/octet-stream, so trust the bytes over the header.
export function detectMimeType(header: string | null, bytes: Uint8Array): string {
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

  if (ascii(0, 4) === "OggS") return "audio/ogg"; // WhatsApp voice notes: Opus in an Ogg container
  if (ascii(4, 4) === "ftyp") return "audio/m4a";
  if (ascii(0, 4) === "RIFF") return "audio/wav";
  if (ascii(0, 4) === "fLaC") return "audio/flac";
  if (ascii(0, 3) === "ID3" || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)) return "audio/mp3";

  const declared = header?.split(";")[0]?.trim().toLowerCase();
  if (declared === "application/ogg") return "audio/ogg";
  if (declared?.startsWith("audio/")) return declared;
  throw new HttpError(415, "That file doesn't look like audio. Share the voice note itself, not a screenshot or link.");
}

async function transcribe(audio: Uint8Array, mimeType: string, model: ModelId, timeoutMs: number): Promise<Transcription> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  const response = await fetch(GEMINI_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
      "api-revision": GEMINI_API_REVISION,
    },
    body: JSON.stringify({
      model,
      input: [
        { type: "text", text: PROMPT },
        { type: "audio", data: Buffer.from(audio).toString("base64"), mime_type: mimeType },
      ],
      response_format: { type: "text", mime_type: "application/json", schema: RESPONSE_SCHEMA },
      // Temperature 0: the same voice note should give the same transcript every time.
      generation_config: { temperature: 0, thinking_level: MODELS[model], thinking_summaries: "none" },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new HttpError(504, "Gemini took too long on this one. Share it to Gbọ́ again.");
    }
    throw error;
  });

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    console.error("Gemini error", response.status, JSON.stringify(body).slice(0, 500));
    const detail = `${response.status} ${JSON.stringify(body).slice(0, 400)}`;
    // 429 = our quota, 503 = Google's model is overloaded ("high demand"). Both pass with time.
    if (response.status === 429 || response.status === 503) {
      throw new HttpError(503, "Gbọ́ is busy right now. Try again in a minute.", detail);
    }
    throw new HttpError(502, "Gemini couldn't process this voice note. Try again in a moment.", detail);
  }

  const raw = extractOutputText(body);
  if (!raw) {
    console.error("Gemini returned no text", JSON.stringify(shapeOf(body)).slice(0, 1000));
    throw new HttpError(502, "Gemini returned an empty answer. Try again.");
  }
  return parseTranscription(raw);
}

// Interactions API replies (revision 2026-05-20) put the answer in
// steps[] → { type: "model_output", content: [{ type: "text", text }] }, after a "thought" step.
// `output_text` (SDK convenience) and `outputs` are accepted too in case the shape shifts.
export function extractOutputText(body: unknown): string | null {
  if (!isRecord(body)) return null;
  if (typeof body.output_text === "string") return body.output_text;

  const items = [
    ...(Array.isArray(body.steps) ? body.steps : []),
    ...(Array.isArray(body.outputs) ? body.outputs : []),
  ];
  const texts: string[] = [];
  for (const item of items) {
    if (!isRecord(item) || item.type === "thought") continue;
    if (typeof item.text === "string") texts.push(item.text);
    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content) if (isRecord(part) && typeof part.text === "string") texts.push(part.text);
  }
  return texts.length > 0 ? texts.join("") : null;
}

export function parseTranscription(raw: string): Transcription {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new HttpError(502, "Gemini's answer wasn't in the expected format. Try again.");
  }
  if (!isRecord(parsed) || typeof parsed.transcript !== "string" || typeof parsed.english !== "string") {
    throw new HttpError(502, "Gemini's answer was missing the transcript. Try again.");
  }
  const known: readonly string[] = ["english", "yoruba", "pidgin", "other"];
  const languages = Array.isArray(parsed.languages)
    ? parsed.languages.filter((l): l is Language => typeof l === "string" && known.includes(l))
    : [];
  return { transcript: parsed.transcript.trim(), english: parsed.english.trim(), languages };
}

export function formatForReading({ transcript, english, languages }: Transcription): string {
  if (!transcript || transcript === "[unclear]") return "Couldn't make out any speech in this voice note.";
  const onlyEnglish = languages.length === 1 && languages[0] === "english";
  if (onlyEnglish || english === transcript) return transcript;
  return `${transcript}\n\nIn English:\n${english}`;
}

function text(body: string, status = 200): Response {
  return new Response(body + "\n", { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function shapeOf(value: unknown): unknown {
  if (typeof value === "string") return value.length < 40 && !value.includes(" ") ? value : `<str ${value.length}>`;
  if (Array.isArray(value)) return value.map(shapeOf);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shapeOf(v)]));
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
