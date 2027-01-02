import {
  type ByteLink,
  FrameLink,
  HostFrameSchema,
  MAX_CHANNELS,
  type HostFrame,
  type WorkerFrame,
} from '../../../contract/index.ts';
import { Outgoing } from './outgoing.ts';

/**
 * THE BROWSER DRIVER, on the worker: it answers the daemon's `open` for a `browser` channel by starting the machine's own browser
 * program (`fyd-browser-worker --host`) and carrying its lines both ways. It is a pipe and nothing else: it starts exactly ONE
 * program, with no argument or environment from the daemon, hands it the `launch` text on its stdin (never a command line or an
 * environment, where other users of this machine could read a proxy's sign-in), and ends it when the channel or the link ends.
 * What the browser does with the launch (Chrome, its DevTools port, the proxy relay) is that program's, on this machine.
 */

export interface DriverChild {
  /** What it wrote, as text, in order; ends when it does. */
  readonly output: AsyncIterable<string>;
  write(text: string): void;
  /** Settles only when the program AND everything it started (Chrome, in a group of its own) are gone: only then is its identity free. */
  readonly exited: Promise<number | null>;
  kill(signal: 'SIGTERM' | 'SIGKILL'): void;
}

export interface BrowserDriverPorts {
  /** The browser program and its leading arguments, or why this machine has none. */
  readonly command: () => readonly string[] | string;
  readonly spawn: (command: readonly string[]) => DriverChild;
  /** Runs `run` after `delayMs`; the returned function cancels it. */
  readonly after: (delayMs: number, run: () => void) => () => void;
  readonly say: (line: string) => void;
  /** Live programs across reconnects, removed only on real child exit; no proxy policy is kept here. */
  readonly identities?: Map<string, DriverChild>;
}

/** How long a program asked to stop gets before it is killed. It reaps Chrome itself, so this is generous. */
export const STOP_GRACE_MS = 10_000;
/** How soon it is looked again whether the link has taken what was sent: this lane says nothing when it has. */
const LOOK_AGAIN_MS = 25;
/** What one lane frame carries: with less at a time, a lane gets less of a busy line than its turn. */
const PIECE_CHARS = 32 * 1024;
const AHEAD_CHARS = PIECE_CHARS;
const TOO_MUCH = 'The browser there said more than this link could carry, so it was closed. Open it again.';

/**
 * What one browser says, by the rules of {@link Outgoing}. A daemon on this road does not say what it took, and many are older than this worker:
 * so more goes once the link has taken the last of it, and never much at a time. It waits for this lane alone, never for the whole link to be
 * empty: each lane has its turn, and beside a command that prints without end the link never is.
 */
function paced(
  frames: FrameLink<HostFrame, WorkerFrame>,
  ch: number,
  after: BrowserDriverPorts['after'],
  tooMuch: () => void,
) {
  let here = 0;
  let over = false;
  let again: (() => void) | undefined;
  const look = (): void => {
    while (!over && here > 0 && frames.waitingBytes === 0) {
      const left = here;
      here = 0;
      outgoing.took(left);
    }
    if (over || here === 0 || again !== undefined) return;
    again = after(LOOK_AGAIN_MS, () => {
      again = undefined;
      look();
    });
  };
  const outgoing = new Outgoing(
    text => {
      here += text.length;
      frames.send({ t: 'data', ch, text });
    },
    () => 0,
    tooMuch,
    AHEAD_CHARS,
    PIECE_CHARS,
  );
  return {
    say: (text: string): void => {
      outgoing.say(text);
      look();
    },
    ended: async (): Promise<void> => {
      const done = outgoing.ended();
      look();
      await done;
    },
    stop: (): void => {
      over = true;
      again?.();
      outgoing.stop();
    },
  };
}

/** Serves the daemon's channels on one link. Returns what to call when the link ends: every program it started is stopped. */
export function serveBrowserChannels(ports: BrowserDriverPorts, pipe: ByteLink): () => void {
  const running = new Map<number, DriverChild>();
  const saying = new Map<number, ReturnType<typeof paced>>();
  const identities = ports.identities ?? new Map<string, DriverChild>();
  const frames = new FrameLink<HostFrame, WorkerFrame>(pipe, HostFrameSchema);

  const stop = (child: DriverChild): void => {
    child.kill('SIGTERM');
    const cancel = ports.after(STOP_GRACE_MS, () => child.kill('SIGKILL'));
    void child.exited.then(cancel);
  };

  frames.onFrame(frame => {
    if (frame.t === 'open') {
      let identity: unknown;
      try {
        identity = JSON.parse(frame.launch).identity;
      } catch {
        /* The browser host refuses malformed launch text. */
      }
      if (typeof identity === 'string' && identities.has(identity)) {
        frames.send({
          t: 'refused',
          ch: frame.ch,
          sentence: 'The earlier browser for this identity is still stopping on this worker. Try again after it exits.',
        });
        return;
      }
      if (running.has(frame.ch) || running.size >= MAX_CHANNELS || identities.size >= MAX_CHANNELS) {
        frames.send({
          t: 'refused',
          ch: frame.ch,
          sentence: 'This machine is already running as many browsers as it may.',
        });
        return;
      }
      const command = ports.command();
      if (typeof command === 'string') {
        frames.send({ t: 'refused', ch: frame.ch, sentence: command });
        return;
      }
      let child: DriverChild;
      try {
        child = ports.spawn(command);
      } catch {
        frames.send({ t: 'refused', ch: frame.ch, sentence: 'This machine could not start its browser program.' });
        return;
      }
      running.set(frame.ch, child);
      if (typeof identity === 'string') {
        identities.set(identity, child);
        void child.exited.then(() => {
          if (identities.get(identity as string) === child) identities.delete(identity as string);
        });
      }
      frames.send({ t: 'opened', ch: frame.ch });
      child.write(`${frame.launch}\n`);
      // The asynchronous output loop must not retain the secret-bearing launch document.
      frame.launch = '';
      let sentence: string | undefined;
      const says = paced(frames, frame.ch, ports.after, () => {
        sentence = TOO_MUCH;
        ports.say(TOO_MUCH);
        stop(child);
      });
      saying.set(frame.ch, says);
      // Its last words are carried before its end is told: an end that overtook them would drop what the browser said last.
      void (async () => {
        try {
          for await (const text of child.output) says.say(text);
        } catch {
          // The pipe closing with the program is the normal end of this stream.
        }
        await says.ended();
        const code = await child.exited;
        says.stop();
        saying.delete(frame.ch);
        running.delete(frame.ch);
        frames.send({ t: 'ended', ch: frame.ch, code, ...(sentence === undefined ? {} : { sentence }) });
      })();
      return;
    }
    const child = running.get(frame.ch);
    if (child === undefined) return;
    if (frame.t === 'data') child.write(frame.text);
    else stop(child);
  });
  frames.onEnd(reason => {
    ports.say(`The link ended (${reason}); stopping ${String(running.size)} browser(s).`);
    for (const says of saying.values()) says.stop();
    for (const child of running.values()) stop(child);
  });
  // Closing ends the frames, and the end above stops every program once.
  return () => frames.close();
}
