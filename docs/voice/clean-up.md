# Voice: clean-up and its debug tools

> Part of the voice docs: [index](../voice.md). The optional pass that repairs a dictated transcript with a hosted chat model (your key), the prompts you can edit, and the two device-local tools that show what it sent and got back.

## Clean-up: prompts you can edit

Clean-up runs once, after Stop, and only on a dictation you made. **Where it runs** depends on where the key is:

- **A key on this device** (Settings › This device › Speed-up keys): the browser calls Groq or Cerebras
  itself — no round trip through a machine, which is the fast path. The key is encrypted in this browser
  and never sent to any machine or agent ([secrets.md](../secrets.md#device-held-speed-up-keys)).
- **Otherwise, the machine's key** (Settings › This machine › Speed-ups): the browser asks the daemon, which
  spends the key from its secret store.
- **Neither:** the raw words are kept, and the review box says to add a key in Settings › This device.

Either way the request is built, and the reply judged, by the same shared code (`@ferretry/protocol`
`stt-cleanup*.ts`), and the conversation it reads is the one the session page already shows.

What it does is configured in the machine's `voice.yaml` (Settings › Dictation edits it; so can you, or `fy config`):

```yaml
postProcessing:
  provider: groq # off | groq | cerebras
  model: openai/gpt-oss-120b # Groq default; openai/gpt-oss-20b is the faster one
  style: fix # off | fix | polish
  prompts: # optional: your own wording; a style you do not list uses the shipped prompt
    fix: 'Fix transcription errors; keep my wording.'
  useConversation: false # send the last few messages as read-only reference
  conversationMessages: 8 # 1–10
```

- **Styles are prompts.** _Fix mistakes only_ corrects transcription errors, punctuation and casing and keeps
  your wording; _Polish_ rewrites into clear sentences with the same meaning; _Off_ does nothing. The shipped
  wording is `DEFAULT_VOICE_CLEANUP_PROMPTS` in `@ferretry/protocol`. **Reset to default** deletes the override
  key, so a later change of the shipped wording reaches you.
- **Use the conversation for context** (off by default) sends the newest N messages of the current session so
  names and terms are spelled right. The machine decides: a device cannot send more than `voice.yaml` allows.
  Turning it on is a loosening, so it waits for the owner to confirm like switching clean-up on.
- **The guard cannot be edited away.** Whichever prompt runs is wrapped in a fixed system message
  (`@ferretry/protocol` `stt-cleanup-guard.ts`, on both paths): only the text in `<dictation>` is corrected, it is never answered or
  continued, and conversation and vocabulary are read-only reference that is never merged in. Your prompt is
  placed under it as a style hint and cannot outrank it. Text inside a block cannot close it.
- **The reply is checked.** If its length diverges grossly from the dictation (Fix is stricter than Polish), it
  repeats a run of five words found only in the conversation, or it leaks the wrapper's tags, clean-up returns
  your raw transcript, marked `kept: "raw"`. A failed check costs nothing but the call.
- **gpt-oss reasoning.** For a `gpt-oss` model the request asks for `reasoning_effort: low` (and Groq's
  `include_reasoning: false`); the reply's separate `reasoning` field is never read.
- Neither the API key nor a transcript is ever logged.

## Seeing what clean-up sent and got back

Two device-local tools, both in Settings › This device. Neither is synced, and neither is ever sent to a daemon.

### Dictation debug (off by default, in memory only)

Switch it on and every clean-up call this tab makes leaves one **debug record**: the provider, model and
endpoint host; timings and token usage; the full request (the always-on guard wrapper, your Fix/Polish
prompt, the conversation that went along, the raw transcript); the provider's raw reply, reasoning included;
each post-processing step (reasoning stripped, the guard's decision and reason, the kept-raw fallback); and
the final text. The review box then shows a **Details** link that opens the record, and Settings lists the
**Recent calls**.

- **Only the last 10 are kept, in this tab's memory.** A reload or switching it off empties them; nothing is
  written to disk (`lib/stt/dictation-debug.ts`). Only the switch itself is remembered.
- **The key is never in a record.** Request headers are redacted by name (`TRACE_REDACTED`), and the
  device path never reads the key at all — it shows a placeholder. A record does hold dictated words and the
  conversation sent with them, which is why it is opt-in and never leaves the tab.
- **Through the daemon** the browser asks for the echo with `debug: true` on `POST /v1/stt/enhance`; the
  reply carries `debug` (a `CleanupTrace`) for that call only, on success and on failure. The daemon does
  not log or keep it. Its raw reply is the parsed JSON re-printed, and it has no first-byte time.
- The record's shape and its redaction are `@ferretry/protocol` `stt-cleanup-debug.ts`.

### Transcription log (on by default)

Every dictation is kept as one entry in this browser's IndexedDB (`lib/stt/transcription-log*.ts`) so words
are never lost to a mis-tap: the time, the conversation it was for, the engine (Parakeet in-browser / Web
Speech), the duration, the raw transcript, the cleaned text, which prompt ran, and whether it was inserted or
discarded. **No audio is stored.** It keeps the newest 200 entries, none older than 30 days. You can search it,
copy from it, put an entry back into the open composer, and clear it with **Clear log**; an off switch stops recording
(what is kept stays until the log is cleared). If the browser refuses storage the log keeps working for the tab and says it
is not saved. An entry links to its debug record while that record is still held.

### Timing: which stage is slow

"Is it transcription or the Groq call?" The two are different stages, and the **speech to text** step is not
the Groq call at all: Parakeet and Browser speech run on this device, and Groq or Cerebras is the **cleanup**
that follows. Every dictation therefore carries a **timeline** of numbers (`lib/stt/dictation-timeline.ts`, the
owner of the shape and the arithmetic), measured on `performance.now()` from the moment you press Stop:

- the recording's length and size, and the time to stop the recorder and decode it (Parakeet);
- **speech to text**: engine, model, wall time, and the one-time model load on the dictation that paid for it;
- reading the conversation a hosted cleanup may see;
- **cleanup**: provider, model, wall time, when the response head arrived, how many attempts, and the tokens the
  provider reported. A call through the daemon also carries the provider time the daemon reported, and its
  attempts and tokens when the debug echo came back;
- the time to put the words into the composer, and how long the review box stayed open.

`Stop to review` is the pipeline's total; `Stop to composer` adds the insertion and leaves out the time you spent
reading. The timeline holds **numbers only**: no words, no audio. It lives on the log entry (this device only,
same switch as the log) and on the debug record while that is held, and is never sent anywhere.

It is shown as a stacked bar (speech to text, cleanup, other) with the milliseconds beside it and the slowest
stage named in words as well as outlined, on each log entry and in the debug sheet's **Timeline** section. The top
of the transcription log summarises the newest 20 timed dictations: median and p90 for speech per engine and for
cleanup per provider and path (nearest-rank percentiles).

What it does **not** have, because it does not exist on these paths: time to first token (the cleanup request is
not streamed, so "first byte" is the response head), key rotation or provider fallback (one provider is chosen per
device), and a cooldown wait (a rate-limited call fails and keeps the raw words; nothing sleeps and retries). The
one retry is the same call without the conversation after the provider found it too big, shown as two attempts.
Browser speech cannot see inside the browser's recogniser, so it reports only how long Stop waited.
