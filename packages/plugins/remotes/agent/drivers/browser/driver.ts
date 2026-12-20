import type { ProxySwitchPort } from '../../proxy/switch.ts';
import {
  type ByteLink,
  chunksOf,
  FrameLink,
  HostFrameSchema,
  MAX_CHANNELS,
  type HostFrame,
  type WorkerFrame,
} from '../../../contract/index.ts';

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
  /** This machine's proxy switch: held while a `proxy` channel is open and applied to each browser launch. Absent: this worker has none. */
  readonly proxy?: ProxySwitchPort;
}

/** How long a program asked to stop gets before it is killed. It reaps Chrome itself, so this is generous. */
export const STOP_GRACE_MS = 10_000;

/** Serves the daemon's channels on one link. Returns what to call when the link ends: every program it started is stopped. */
export function serveBrowserChannels(ports: BrowserDriverPorts, pipe: ByteLink): () => void {
  ports.proxy?.reset?.();
  const running = new Map<number, DriverChild>();
  /** Browser opens waiting for this machine's proxy to be asked, and the `proxy` channels held (each with what lets go of its switch). */
  const starting = new Set<number>();
  const switches = new Map<number, () => void>();
  let over = false;
  const frames = new FrameLink<HostFrame, WorkerFrame>(pipe, HostFrameSchema);

  const stop = (child: DriverChild): void => {
    child.kill('SIGTERM');
    const cancel = ports.after(STOP_GRACE_MS, () => child.kill('SIGKILL'));
    void child.exited.then(cancel);
  };

  /** Starts the browser program for `ch` with the launch text (already prepared). */
  const start = (ch: number, launch: string): void => {
    const command = ports.command();
    if (typeof command === 'string') {
      frames.send({ t: 'refused', ch, sentence: command });
      return;
    }
    let child: DriverChild;
    try {
      child = ports.spawn(command);
    } catch {
      frames.send({ t: 'refused', ch, sentence: 'This machine could not start its browser program.' });
      return;
    }
    running.set(ch, child);
    frames.send({ t: 'opened', ch });
    child.write(`${launch}\n`);
    // Its last words are carried before its end is told: an end that overtook them would drop what the browser said last.
    void (async () => {
      try {
        for await (const text of child.output)
          for (const chunk of chunksOf(text)) frames.send({ t: 'data', ch, text: chunk });
      } catch {
        // The pipe closing with the program is the normal end of this stream.
      }
      const code = await child.exited;
      running.delete(ch);
      frames.send({ t: 'ended', ch, code });
    })();
  };

  /** A `proxy` channel: no program runs; the switch is held until the channel closes. */
  const openSwitch = (ch: number, launch: string): void => {
    if (ports.proxy === undefined) {
      frames.send({ t: 'refused', ch, sentence: 'This machine has no proxy switch.' });
      return;
    }
    const held = ports.proxy.accept(launch);
    if (!held.ok) {
      frames.send({ t: 'refused', ch, sentence: held.sentence });
      return;
    }
    switches.set(ch, held.release);
    frames.send({ t: 'opened', ch });
  };

  frames.onFrame(frame => {
    if (frame.t === 'open') {
      if (frame.kind === 'proxy') {
        if (!switches.has(frame.ch) && !running.has(frame.ch) && !starting.has(frame.ch))
          openSwitch(frame.ch, frame.launch);
        return;
      }
      if (running.has(frame.ch) || starting.has(frame.ch) || running.size + starting.size >= MAX_CHANNELS) {
        frames.send({
          t: 'refused',
          ch: frame.ch,
          sentence: 'This machine is already running as many browsers as it may.',
        });
        return;
      }
      const proxy = ports.proxy;
      if (proxy === undefined) {
        start(frame.ch, frame.launch);
        return;
      }
      starting.add(frame.ch);
      void proxy.prepare(frame.launch).then(prepared => {
        // A close that came while the proxy was being asked for ends this open without starting anything.
        if (!starting.delete(frame.ch) || over) return;
        if ('refused' in prepared) frames.send({ t: 'refused', ch: frame.ch, sentence: prepared.refused });
        else start(frame.ch, prepared.launch);
      });
      return;
    }
    const release = switches.get(frame.ch);
    if (release !== undefined) {
      if (frame.t === 'close') {
        switches.delete(frame.ch);
        release();
        frames.send({ t: 'ended', ch: frame.ch, code: 0 });
      }
      return;
    }
    if (frame.t === 'close' && starting.delete(frame.ch)) return;
    const child = running.get(frame.ch);
    if (child === undefined) return;
    if (frame.t === 'data') child.write(frame.text);
    else stop(child);
  });
  frames.onEnd(reason => {
    over = true;
    for (const release of switches.values()) release();
    switches.clear();
    ports.say(`The link ended (${reason}); stopping ${String(running.size)} browser(s).`);
    for (const child of running.values()) stop(child);
  });
  // Closing ends the frames, and the end above stops every program once.
  return () => frames.close();
}
