// Scores Gemini models against voice notes you've transcribed by hand.
//
// Put pairs in eval/audio/:  note-01.opus + note-01.txt (your correct transcript)
// Then:  GBO_URL=https://your-app.vercel.app GBO_TOKEN=... npm run eval
//   optional: MODELS=gemini-3.5-flash-lite,gemini-3.6-flash
//
// Reports word error rate (WER) two ways:
//   WER        exact words, tone marks included (ṣé ≠ se)
//   WER-plain  tone marks and underdots stripped, so it only measures the words
import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

const AUDIO_DIR = join(import.meta.dirname, "..", "eval", "audio");
const RESULTS_DIR = join(import.meta.dirname, "..", "eval", "results");
const AUDIO_EXTENSIONS = new Set([".opus", ".ogg", ".m4a", ".mp3", ".wav", ".aac", ".flac"]);

const baseUrl = process.env.GBO_URL?.replace(/\/$/, "");
const token = process.env.GBO_TOKEN;
const models = (process.env.MODELS ?? "gemini-3.5-flash-lite,gemini-3.6-flash").split(",").map((m) => m.trim());

if (!baseUrl || !token) {
  console.error("Set GBO_URL (your Vercel URL) and GBO_TOKEN (one of your access tokens).");
  process.exit(1);
}

type Row = { note: string; model: string; wer: number; werPlain: number; ms: number; hypothesis: string };

function normalise(text: string, plain: boolean): string[] {
  let t = text.normalize("NFC").toLowerCase().replace(/\[unclear\]/g, " ");
  if (plain) t = t.normalize("NFD").replace(/\p{M}/gu, "");
  return t
    .replace(/[^\p{L}\p{N}\p{M}' ]+/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

// Word-level Levenshtein distance divided by reference length.
export function wordErrorRate(reference: string, hypothesis: string, plain = false): number {
  const ref = normalise(reference, plain);
  const hyp = normalise(hypothesis, plain);
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  let previous = Array.from({ length: hyp.length + 1 }, (_, j) => j);
  for (let i = 1; i <= ref.length; i++) {
    const current = [i];
    for (let j = 1; j <= hyp.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
    }
    previous = current;
  }
  return (previous[hyp.length] ?? 0) / ref.length;
}

const files = (await readdir(AUDIO_DIR).catch(() => [] as string[])).filter((f) => AUDIO_EXTENSIONS.has(extname(f)));
const pairs: { note: string; audioPath: string; reference: string }[] = [];
for (const file of files) {
  const note = basename(file, extname(file));
  const reference = await readFile(join(AUDIO_DIR, `${note}.txt`), "utf8").catch(() => null);
  if (reference === null) console.warn(`skip ${file}: no ${note}.txt reference`);
  else pairs.push({ note, audioPath: join(AUDIO_DIR, file), reference });
}
if (pairs.length === 0) {
  console.error(`No audio + .txt pairs found in ${AUDIO_DIR}`);
  process.exit(1);
}

const rows: Row[] = [];
for (const { note, audioPath, reference } of pairs) {
  const audio = await readFile(audioPath);
  for (const model of models) {
    const started = Date.now();
    const res = await fetch(`${baseUrl}/api/transcribe?model=${encodeURIComponent(model)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
      body: audio,
    });
    const json = (await res.json()) as { transcript?: string; error?: string };
    if (!res.ok || typeof json.transcript !== "string") {
      console.warn(`${note} / ${model}: ${json.error ?? res.status}`);
      continue;
    }
    rows.push({
      note,
      model,
      wer: wordErrorRate(reference, json.transcript),
      werPlain: wordErrorRate(reference, json.transcript, true),
      ms: Date.now() - started,
      hypothesis: json.transcript,
    });
    console.log(`${note} / ${model}: WER ${(rows.at(-1)!.wer * 100).toFixed(1)}%`);
  }
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1);
console.log("\nmodel                     notes   WER     WER-plain  avg time");
for (const model of models) {
  const r = rows.filter((row) => row.model === model);
  console.log(
    `${model.padEnd(26)}${String(r.length).padEnd(8)}${pct(mean(r.map((x) => x.wer))).padEnd(8)}` +
      `${pct(mean(r.map((x) => x.werPlain))).padEnd(11)}${(mean(r.map((x) => x.ms)) / 1000).toFixed(1)}s`,
  );
}

await mkdir(RESULTS_DIR, { recursive: true });
const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
const csv = [
  "note,model,wer,wer_plain,ms,hypothesis",
  ...rows.map((r) => [r.note, r.model, r.wer.toFixed(4), r.werPlain.toFixed(4), r.ms, r.hypothesis].map(csvCell).join(",")),
].join("\n");
const out = join(RESULTS_DIR, `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`);
await writeFile(out, csv + "\n");
console.log(`\nSaved ${out}`);
