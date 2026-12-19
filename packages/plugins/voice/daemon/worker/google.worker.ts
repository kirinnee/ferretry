/**
 * THE GOOGLE SPEECH WORKER: the program Google's `libmediapipe` runs in, held by the native speech host (`speech-host.ts google`), so
 * a fault inside the library ends that child process and nothing else. It does no decoding of its own: every request is answered
 * by the core (`lib/google/core.ts`) over the real C port (`google-ffi.ts`).
 *
 * NO NETWORK, and it loads only the two paths the daemon sends after hashing them against their pins.
 */
import { createGoogleCore } from '../lib/google/core.ts';
import type { GoogleReply, GoogleRequest } from '../lib/google/protocol.ts';
import { openLibrary, probeLibrary } from './google-ffi.ts';

declare const self: {
  onmessage: ((event: { readonly data: GoogleRequest }) => void) | null;
  postMessage(reply: unknown): void;
};

const core = createGoogleCore({
  open: openLibrary,
  probe: probeLibrary,
  rss: () => process.memoryUsage().rss,
  now: () => performance.now(),
});

self.onmessage = event => {
  const request = event.data;
  // `fyd --check` starts this thread with nothing granted and asks `{ probe: true }`: answering it proves the program loaded.
  if ((request as { probe?: unknown }).probe === true) {
    self.postMessage({ probe: true, ok: true });
    return;
  }
  let reply: GoogleReply;
  try {
    reply = core.answer(request);
  } catch (error) {
    // A failure says what failed and nothing it held. Only a load or a probe says why: its error names a file or a library, never audio.
    const why = request.kind === 'load' || request.kind === 'probe';
    reply = {
      id: request.id,
      ok: false,
      sentence: `The speech engine could not ${request.kind}${why ? `: ${String((error as Error)?.message ?? error).slice(0, 300)}` : ''}.`,
    };
  }
  self.postMessage(reply);
};
