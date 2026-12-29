/** The speech engine's install state, install and removal (the models folder on this machine). */
import { route } from '@ferretry/kernel/manifest';
import { cap } from '@ferretry/core-gate/contract';
import { fragment } from '../kit.ts';

export default fragment({
  routes: [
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
    route('POST /v1/voice/engine/cancel', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('voice', 'configure'),
      noStore: true,
      audit: { skip: 'stops a download this person started and deletes what it saved; carries no secret and no audio' },
      guard: { none: 'a state, byte counts and one fixed sentence; no audio and no transcript' },
      naturallyIdempotent: 'a repeat finds no install running and changes nothing',
    }),
    route('POST /v1/voice/engine/stop-words', {
      minimum: 'operator',
      caller: 'person',
      capability: cap('voice', 'configure'),
      noStore: true,
      audit: {
        skip: 'downloads one small pinned, hash-checked public model onto this machine; carries no secret and no audio',
      },
      guard: { none: 'a state, byte counts and one fixed sentence; no audio and no transcript' },
      naturallyIdempotent: 'a repeat joins the download already running and does nothing once the files are whole',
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
  ],
});
