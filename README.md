# Gbọ́

Gbọ́ (Yoruba for "hear") transcribes WhatsApp voice notes. It handles Yoruba-accented English, Yoruba with tone marks, Nigerian Pidgin, and any mix of the three.

You long-press a voice note in WhatsApp, tap **Share**, and pick **Gbọ́**. A few seconds later you see the transcript, plus an English version if the note wasn't all English.

```
iPhone Shortcut ──audio──▶ Vercel function (api/transcribe.ts) ──▶ Gemini 3.5 Flash-Lite
               ◀──text───                                     ◀── transcript + English
```

## Why it exists, and what I found

Most Nigerians I message mix Yoruba, Pidgin and English in a single voice note. I built Gbọ́ to see whether a current multimodal model could transcribe that reliably enough for everyday use.

It can't yet. Gemini handles the English and Pidgin parts, but on the Yoruba parts it produces a different guess each time the same note is run. This matches 2026 benchmarks on code-switched Yoruba, where every system tested gets the Yoruba words wrong almost every time. I've paused the app. The question I care about now is what kind of data and fine-tuning would close that gap.

**Where to look:**

| File | What it shows |
|---|---|
| [`scripts/eval.ts`](scripts/eval.ts) | Evaluation harness. It computes word error rate (WER) two ways: with tone marks, where *ṣé ≠ se*, and without them. That separates "wrong word" from "right word, wrong tone". It runs every model on the same notes and saves results as CSV. |
| [`api/transcribe.ts`](api/transcribe.ts) | The service. It uses a constrained prompt (no guessing, `[unclear]` for unclear audio), a JSON schema for the output, and temperature 0. It detects the audio format from the file's bytes, falls back to a faster model when the main one is overloaded, and logs only metadata, never the audio or the words. |
| [`scripts/smoke.ts`](scripts/smoke.ts) | End-to-end tests against a fake Gemini, so they run without an API key. |

The eval set (real voice notes and my hand transcripts) isn't in this repository because the recordings are private.

## 1. One-time setup (about 15 minutes, on the Mac)

**Get a Gemini key.** Go to [aistudio.google.com](https://aistudio.google.com) and choose **Get API key**. Turn on billing for that project. On the free tier, Google may use what you send to improve its products, and these are your friends' voice notes. Paid use costs about $0.002 per minute of audio, so a hundred voice notes a week comes to under a dollar a month.

**Make one access key per person.** Run this once for each person and note who each key is for:

```bash
npm run token
```

**Deploy.** From this folder:

```bash
vercel login
```

```bash
vercel link
```

```bash
vercel env add GEMINI_API_KEY production
```

When it asks for the value of `ACCESS_TOKENS`, enter `name:key` pairs separated by commas, for example `dara:Xy3...,tobi:Qm9...`.

```bash
vercel env add ACCESS_TOKENS production
```

```bash
vercel --prod
```

Open `https://gbo-phi.vercel.app/api/transcribe` in a browser. It should say "Gbọ́ is running."

## 2. Get the Shortcut onto an iPhone

**Easiest: import the ready-made file.** AirDrop `shortcut/Gbọ́.shortcut` to the iPhone (or send it over iMessage or Files) and tap it. Shortcuts asks for that person's access key on import, so the same file works for everyone. To rebuild it after changing the URL, run:

```bash
python3 scripts/build_shortcut.py
```

**Or build it by hand**, if the import doesn't work on your iOS version:

1. Open **Shortcuts**, tap **+**, and name the shortcut **Gbọ́**.
2. Tap the **ⓘ** (Details) button and turn on **Show in Share Sheet**. Back in the editor, tap the blue input types in the first row ("Receive … from Share Sheet") and keep only **Files** and **Media** selected.
3. Add a **Text** action and paste your access key into it. This is the only line a friend needs to change.
4. Add **Get Contents of URL**:
   - URL: `https://gbo-phi.vercel.app/api/transcribe?format=text`
   - Tap **Show More**. Method: **POST**.
   - Headers: add `Authorization`, with the value `Bearer ` (with a space after it) followed by the **Text** variable from step 3.
   - Request Body: **File**, then pick **Shortcut Input**.
5. Add **Show Result** (the default input is the URL's contents).
6. Optional: add **Copy to Clipboard** after it, so the text is ready to paste.

**Using it in WhatsApp:** long-press the voice note, tap **Forward**, tap the **Share** icon at the bottom right, and pick **Gbọ́**. If it isn't in the list, scroll to **Edit Actions** and add it to Favourites so it appears at the top next time.

**Giving it to friends:** in Shortcuts, long-press Gbọ́, choose **Share**, then **Copy iCloud Link**. Send the link with *their own* key, and tell them to paste the key into the Text action. Each person has their own key, so you can cut one person off without affecting anyone else.

## 3. Check it's accurate

Accuracy needs to be measured, not assumed. Collect 30–50 real voice notes (with the sender's permission) and type out a correct transcript for each. Save them as pairs in `eval/audio/`:

```
eval/audio/note-01.opus
eval/audio/note-01.txt   ← what was actually said, with tone marks
```

To get the audio off your phone: long-press the voice note, tap Forward, tap Share, then choose **Save to Files** and AirDrop it to the Mac.

```bash
GBO_URL=https://gbo-phi.vercel.app GBO_TOKEN=<your key> npm run eval
```

The script compares models on the same notes and saves a CSV to `eval/results/`. It reports two scores:

- **WER**: word error rate, with tone marks counted, so "se" for "ṣé" is an error.
- **WER-plain**: the same with tone marks ignored, so it only measures whether the words are right.

`eval/` is git-ignored, so voice notes never end up in a repository.

## When something goes wrong

The Shortcut shows the server's message as it is:

| You see | What to do |
|---|---|
| "This shortcut's key isn't recognised" | The key in the Text action is missing, mistyped, or not in `ACCESS_TOKENS`. Redeploy after changing env vars. |
| "No audio arrived" | Share the voice note itself (Forward, then Share), not the chat. |
| "Gbọ́ is busy right now" | Gemini rate limit. Wait a minute. |
| "Gemini couldn't process this" | Check `vercel logs`, which show the Gemini error but never what was said. |

## Development

```bash
npm install
```

```bash
npm run typecheck
```

`npm run smoke` runs the endpoint against a fake Gemini, so it needs no key.

```bash
npm run smoke
```

To change models without editing code, set the `GEMINI_MODEL` env var, or add `?model=gemini-3.6-flash` to the URL. The allowed models are listed in `MODELS` in [api/transcribe.ts](api/transcribe.ts).

**Privacy:** the server keeps nothing. Logs record who used it, the model, the file size, the time taken and the languages detected. They never include the audio or the words.
