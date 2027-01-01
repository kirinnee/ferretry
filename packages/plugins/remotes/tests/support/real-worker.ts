import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type ByteLink,
  ChannelReader,
  type DaemonMessage,
  type Picture,
  type WorkerMessage,
  WorkerMessageSchema,
  encodeMessage,
} from '../../contract/index.ts';
import { registerWorker } from './register-worker.ts';
import { workerMachine } from './worker-machine.ts';

const MAIN = fileURLToPath(new URL('../../agent/main.ts', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./relay-preload.ts', import.meta.url));

export const until = async (what: string, ready: () => boolean, ms = 30_000): Promise<void> => {
  for (let spin = 0; spin < ms / 10; spin += 1) {
    if (ready()) return;
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error(`never happened: ${what}`);
};
export const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

/**
 * THE REAL `agent/main.ts` AS A PROCESS, linked to the real daemon-side link of `worker-machine.ts`. A rendezvous served on 127.0.0.1
 * hands every frame of the program's WebSocket to the real rendezvous Durable Object; a test-only `bun --preload`
 * (`relay-preload.ts`) answers the program's one directory fetch and points its WebSocket there. Nothing of the product is switched.
 * The returned object is the DAEMON's end of the worker's `phones` lane: `say` writes the daemon's messages, `heard` and `pictures`
 * are what the worker sent.
 */
export async function realWorker(options: {
  readonly androidHome: string;
  /** The program's HOME: a throwaway directory unless a test needs the real one (the emulator's AVDs live under it). */
  readonly home?: string;
  readonly extraEnv?: Readonly<Record<string, string>>;
}) {
  const cleanups: (() => void | Promise<void>)[] = [];
  const machine = await workerMachine();
  const root = mkdtempSync(join(tmpdir(), 'fyw-proc-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const keys = join(root, 'worker');
  await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, keys);

  type Adapted = ReturnType<typeof machine.bridge.openSocket>;
  const server = Bun.serve<{ path: string; adapted?: Adapted }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request, bun) =>
      bun.upgrade(request, { data: { path: new URL(request.url).pathname } })
        ? undefined
        : new Response('no', { status: 400 }),
    websocket: {
      open: ws => {
        const adapted = machine.bridge.openSocket(`https://relay.example${ws.data.path}`);
        ws.data.adapted = adapted;
        adapted.onmessage = event => ws.send(new Uint8Array(event.data as ArrayBuffer));
        adapted.onclose = event => ws.close(event.code >= 1000 && event.code < 5000 ? event.code : 1011, event.reason);
      },
      message: (ws, message) => {
        // The edge answers a ping itself; no other text is part of the protocol.
        if (typeof message === 'string') return void (message === 'fy-ping' && ws.send('fy-pong'));
        const bytes = message;
        ws.data.adapted?.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      },
      close: ws => ws.data.adapted?.close(),
    },
  });
  cleanups.push(() => void server.stop(true));

  const child: ChildProcess = spawn(process.execPath, ['--preload', PRELOAD, MAIN, 'run', '--offer', 'android'], {
    env: {
      PATH: process.env.PATH,
      HOME: options.home ?? root,
      FYW_HOME: keys,
      FYW_NAME: 'build box',
      ANDROID_HOME: options.androidHome,
      FYW_TEST_RELAY_PORT: String(server.port),
      ...options.extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const output: string[] = [];
  child.stdout?.on('data', chunk => output.push(String(chunk)));
  child.stderr?.on('data', chunk => output.push(String(chunk)));
  cleanups.push(() => {
    if (child.pid !== undefined && child.exitCode === null) child.kill('SIGTERM');
  });

  const stop = async (): Promise<void> => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  };
  try {
    await until('the worker links', () => machine.registry.live().length === 1, 90_000);
  } catch (error) {
    await stop(); // a program that never linked is stopped, never left running behind the failure
    // What the program itself said, so a run that never linked says why (the worker logs no secret, text or position).
    throw new Error(
      `${(error as Error).message}; exit=${String(child.exitCode)}; output: ${output.join('').slice(-3000)}`,
    );
  }
  const worker = machine.registry.live()[0];
  if (worker === undefined) throw new Error('no worker');
  const lane: ByteLink = worker.lane('phones');
  const reader = new ChannelReader<WorkerMessage>(WorkerMessageSchema);
  const heard: WorkerMessage[] = [];
  const pictures: Picture[] = [];
  lane.onData(run => {
    const step = reader.feed(run);
    if (!step.ok) throw new Error(step.sentence);
    for (const frame of step.frames)
      if (frame.kind === 'message') heard.push(frame.message);
      else pictures.push(frame.picture);
  });
  return {
    child,
    output: () => output.join(''),
    heard,
    pictures,
    say(message: DaemonMessage): void {
      const frame = encodeMessage(message);
      if (frame === undefined) throw new Error('too large');
      for (let at = 0; at < frame.length; ) {
        const taken = lane.write(frame.subarray(at));
        if (taken <= 0) throw new Error('lane full');
        at += taken;
      }
    },
    last: <T extends WorkerMessage['t']>(kind: T) =>
      heard.filter((message): message is Extract<WorkerMessage, { t: T }> => message.t === kind).at(-1),
    answer: (req: number) =>
      heard.find(
        (message): message is Extract<WorkerMessage, { t: 'result' }> => message.t === 'result' && message.req === req,
      ),
    stop,
  };
}
