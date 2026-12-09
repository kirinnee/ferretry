import { audit, cap } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';

/** The voice plugin's HTTP routes, in a fragment of the manifest (`manifest.ts` imports it) so that file stays under its size cap; each carries its own idempotency mark. */
export const voiceRoutes = [
  route('POST /v1/stt/enhance', {
    minimum: 'operator',
    caller: 'person',
    audit: {
      skip: 'not recorded today (no rule in lib/audit/routes.ts); the payload is dictated speech and is never logged',
    },
    guard: { none: 'the dictated transcript and its repaired copy; no pane, page or vault text' },
    naturallyIdempotent:
      'a pure function of the transcript sent: it keeps no state and a repeat returns a repaired copy; a repeat spends one more call',
  }),
  route('GET /v1/voice/engine', {
    minimum: 'operator',
    caller: 'any',
    capability: cap('voice', 'use'),
    noStore: true,
    audit: { skip: 'a read of an install state, sizes and counters' },
    guard: { none: 'a state, byte counts and one fixed sentence; no audio and no transcript' },
  }),
  route('POST /v1/voice/engine/install', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('voice', 'configure'),
    noStore: true,
    // Public model files and one native library (the install puts native CODE in the daemon), all pinned and hash-checked; no secret is sent and none is returned.
    audit: {
      skip: 'downloads pinned files onto this machine, INCLUDING a compiled native library the daemon later loads into its own process (hash-checked before every load); no audit kind records it yet (declared gap, docs/design/voice-modes.md §2.3.1); carries no secret and no audio',
    },
    guard: { none: 'a state, byte counts and one fixed sentence; no audio and no transcript' },
    naturallyIdempotent:
      'a repeat joins the install already running and skips files already whole, so it ends in the same installed engine',
  }),
  route('DELETE /v1/voice/engine', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('voice', 'configure'),
    noStore: true,
    audit: { skip: 'deletes the downloaded speech files from this machine; carries no secret and no audio' },
    guard: { none: 'a state, byte counts and one fixed sentence; no audio and no transcript' },
    naturallyIdempotent: 'deleting named files: a repeat finds none and leaves the same empty state',
  }),
  // The reply voice (Kokoro): installed apart from the speech engine; the same three acts and the same two capabilities.
  route('GET /v1/voice/reply-voice', {
    minimum: 'operator',
    caller: 'any',
    capability: cap('voice', 'use'),
    noStore: true,
    audit: { skip: 'a read of an install state, sizes and a measurement' },
    guard: { none: 'a state, byte counts and one fixed sentence; no audio and no text that was spoken' },
  }),
  route('POST /v1/voice/reply-voice/install', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('voice', 'configure'),
    noStore: true,
    audit: {
      skip: 'downloads pinned files onto this machine, INCLUDING a compiled native library the daemon later loads into its own process (hash-checked before every load); no audit kind records it yet (declared gap, docs/design/voice-modes.md §2.3.1); carries no secret and no audio',
    },
    guard: { none: 'a state, byte counts and one fixed sentence; no audio and no text that was spoken' },
    naturallyIdempotent:
      'a repeat joins the install already running and skips files already whole, so it ends in the same installed voice',
  }),
  route('DELETE /v1/voice/reply-voice', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('voice', 'configure'),
    noStore: true,
    audit: { skip: 'deletes the downloaded voice files from this machine; carries no secret and no audio' },
    guard: { none: 'a state, byte counts and one fixed sentence; no audio and no text that was spoken' },
    naturallyIdempotent: 'deleting named files: a repeat finds none and leaves the same empty state',
  }),
  // ElevenLabs as the reply voice: which voice, which model and what is spent today. A read of names and counts; the key is not opened.
  route('GET /v1/voice/reply-voice/elevenlabs', {
    minimum: 'operator',
    caller: 'any',
    capability: cap('voice', 'use'),
    noStore: true,
    audit: { skip: 'a read of a chosen voice id, a count of characters and whether a key name exists' },
    guard: { none: 'ids, counts and booleans; no key, no audio and no text that was spoken' },
  }),
  // The picker's list spends the key once, on the owner's account, to read the voices it can speak with: a person's act.
  route('GET /v1/voice/reply-voice/elevenlabs/voices', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('secrets', 'use'),
    noStore: true,
    audit: audit('secrets.used'),
    guard: {
      none: 'voice ids and names the account holds; never the provider body, a key or a text that was spoken',
    },
  }),
  route('GET /v1/speedups', {
    minimum: 'operator',
    caller: 'any',
    capability: cap('secrets', 'use'),
    noStore: true,
    audit: { skip: 'a read of secret names and instants; it never opens the vault' },
    guard: { none: 'names, booleans, instants and fixed sentences; no key and no provider body' },
  }),
  route('POST /v1/speedups/:provider/test', {
    minimum: 'operator',
    caller: 'any',
    capability: cap('secrets', 'use'),
    noStore: true,
    // A Test spends one provider key on the operator's account; the secret's NAME is the subject.
    audit: audit('secrets.used'),
    guard: { none: 'a code and one fixed sentence; never the provider body' },
    naturallyIdempotent:
      'the stored result for the provider is replaced by the newest, never appended; a repeat spends one more call',
  }),
  // A phone's own voice mode asks the machine to tell the ferret once; the machine's stream does the same from its own side.
  route('POST /v1/voice/entry', {
    minimum: 'operator',
    caller: 'person',
    // Voice chat needs BOTH use grants, as the stream does: this is the voice half, and the handler asks for `fleet.use`.
    capability: cap('voice', 'use'),
    noStore: true,
    audit: {
      skip: "a fixed sentence of the machine's own, with none of the person's words; a stream sends it unrecorded as well",
    },
    guard: { none: 'a ferret name and a session name in; a boolean out; no pane, page or vault text' },
    naturallyIdempotent:
      "the registry's claim answers sent:false for a chat already announced, and the send carries entrySendId(session), which the Mailbox ledger dedups",
  }),
  route('POST /v1/voice/kept/:turn/send', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('voice', 'use'),
    noStore: true,
    // The handler records the send itself, the way the stream records a turn it sends (a ferret id, never the words).
    audit: {
      skip: 'the handler writes the same agent.prompted record a typed send leaves: the ferret, never the words',
    },
    guard: {
      none: 'a turn number, a stream id and a ferret name in; a state out; the kept words are never returned',
    },
    naturallyIdempotent:
      "sends under the turn's original id <streamId>:<turn>, so the Mailbox ledger makes a repeat one message; a state already sent answers sent again",
  }),
  route('POST /v1/voice/kept/:turn/drop', {
    minimum: 'operator',
    caller: 'person',
    capability: cap('voice', 'use'),
    noStore: true,
    audit: { skip: 'forgets words held in memory for ten minutes; nothing is sent and nothing is read out' },
    guard: { none: 'a turn number, a stream id and a ferret name in; a state out; no words' },
    naturallyIdempotent: 'nothing kept is also dropped: a repeat answers dropped and changes nothing',
  }),
];
