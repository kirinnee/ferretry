import type { GoogleReply, GoogleRequest } from './protocol.ts';
import type { GoogleCPort, GoogleProbe } from './port.ts';
import { Transcript } from './transcript.ts';

const MEMORY_UNIT = 1_048_576;

/** How the core reaches the library: opens it by path (the real one dlopens; a suite names a fake) and probes one. */
export interface GoogleOpener {
  readonly open: (libPath: string) => GoogleCPort;
  readonly probe: GoogleProbe;
  /** The process's resident memory, for the model's share of it. */
  readonly rss: () => number;
  /** Milliseconds, monotonic. */
  readonly now: () => number;
}

/**
 * THE WORKER'S WHOLE BEHAVIOUR, apart from the library itself: the requests the daemon sends, answered over a {@link GoogleCPort}.
 * One transcriber, one open turn at a time (the daemon holds the turn's lock). Nothing in a failure's sentence can hold a word:
 * a load or probe says what the library said, every other request says only what it was asked to do.
 */
export function createGoogleCore(opener: GoogleOpener): { answer(request: GoogleRequest): GoogleReply } {
  let port: GoogleCPort | undefined;
  let handle: object | undefined;
  let transcript = new Transcript();
  let decodeMs = 0;
  let fed = 0;

  const loaded = (): { port: GoogleCPort; handle: object } => {
    if (port === undefined || handle === undefined) throw new Error('the speech models are not loaded');
    return { port, handle };
  };
  const timed = <T>(work: () => T): T => {
    const began = opener.now();
    try {
      return work();
    } finally {
      decodeMs += opener.now() - began;
    }
  };
  const restart = (): void => {
    transcript = new Transcript();
    decodeMs = 0;
    fed = 0;
  };

  return {
    answer(request) {
      const { id } = request;
      switch (request.kind) {
        case 'probe':
          opener.probe(request.lib);
          return { id, ok: true, kind: 'probe' };
        case 'load': {
          const began = opener.now();
          const before = opener.rss();
          port = opener.open(request.lib);
          handle = port.create(request.model);
          port.prewarm(handle);
          restart();
          return {
            id,
            ok: true,
            kind: 'load',
            loadMs: opener.now() - began,
            memoryMb: Math.round(Math.max(0, opener.rss() - before) / MEMORY_UNIT),
          };
        }
        case 'push': {
          const open = loaded();
          fed += request.samples.length;
          transcript.take(timed(() => open.port.transcribe(open.handle, request.samples)));
          const words = transcript.changed();
          return { id, ok: true, kind: 'push', ...(words === undefined ? {} : { words }) };
        }
        case 'finish': {
          const open = loaded();
          // A turn with no audio has nothing to flush: the transcriber is not asked to finish a stream it never began.
          // Whether or not the flush worked, none of this turn's words stay for the next one (the daemon ends a host whose flush failed).
          try {
            if (fed > 0) transcript.take(timed(() => open.port.finish(open.handle)));
            return { id, ok: true, kind: 'finish', text: transcript.text, decodeMs };
          } finally {
            restart();
          }
        }
        case 'reset': {
          try {
            if (fed > 0 && port !== undefined && handle !== undefined) port.finish(handle);
          } finally {
            restart();
          }
          return { id, ok: true, kind: 'reset' };
        }
        case 'release': {
          if (port !== undefined && handle !== undefined) port.close(handle);
          port = undefined;
          handle = undefined;
          restart();
          return { id, ok: true, kind: 'release' };
        }
      }
    },
  };
}
