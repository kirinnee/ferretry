/** The reply voice: Kokoro, installed apart from the speech engine, and ElevenLabs as the optional alternative. */
import { audit, cap } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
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
    route('POST /v1/voice/reply-voice/cancel', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('voice', 'configure'),
      noStore: true,
      audit: { skip: 'stops a download this person started and deletes what it saved; carries no secret and no audio' },
      guard: { none: 'a state, byte counts and one fixed sentence; no audio and no text that was spoken' },
      naturallyIdempotent: 'a repeat finds no install running and changes nothing',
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
  ],
});
