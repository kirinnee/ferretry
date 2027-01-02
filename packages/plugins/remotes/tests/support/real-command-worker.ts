import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadIdentity } from '../../agent/key-file.ts';
import { addYesKey } from '../../agent/commands/owner.ts';
import { type RemoteCommandEnd, type YesAllows, yesWords } from '../../contract/index.ts';
import { RemoteCommands } from '../../daemon/lib/commands.ts';
import { RemotePages } from '../../daemon/lib/pages.ts';
import { quietLog } from './far-end.ts';
import { ownerPasskey } from './owner-passkey.ts';
import { until } from './real-worker.ts';
import { registerWorker } from './register-worker.ts';
import { workerMachine } from './worker-machine.ts';

const MAIN = fileURLToPath(new URL('../../agent/main.ts', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./relay-preload.ts', import.meta.url));
export const FERRET = 'mabc1234-0011aabb';

/** What goes over the line at once. */
const PIECE_BYTES = 4_096;

type Change = (bytes: Uint8Array) => readonly Uint8Array[];

/**
 * THE REAL `fyw run` AS A PROCESS, started for commands unless a row says otherwise, linked through the real rendezvous to this side's real commands, with an owner's passkey in
 * software. Every byte that passes the rendezvous is kept (`relay.bytes`) and can be changed on its way (`relay.toWorker`), which is all a
 * relay that turned against its users could do.
 */
export async function realCommandWorker(
  options: {
    readonly env?: Readonly<Record<string, string>> /** What it is started for. */;
    readonly offer?: string;
    /** Waits for no link: the row has its own way to see that the program is up. */
    readonly unlinked?: boolean;
  } = {},
) {
  const cleanups: (() => void | Promise<void>)[] = [];
  const stopAll = async (): Promise<void> => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  };
  const machine = await workerMachine();
  const clock = {
    after: (delay: unknown, run: () => void) => {
      const handle = setTimeout(run, Number(delay));
      return () => clearTimeout(handle);
    },
  } as never;
  const commands = new RemoteCommands(machine.registry, clock, quietLog);
  const pages = new RemotePages(machine.registry, clock);
  const grants = new Set<string>();
  commands.grantsOn(() => [...grants]);
  const root = mkdtempSync(join(tmpdir(), 'fyw-cmd-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const keys = join(root, 'worker');
  await registerWorker(machine, machine.service.mint('full', undefined, 'worker').code, keys);
  const passkey = await ownerPasskey();
  addYesKey(passkey.key, { directory: keys });
  const worker = loadIdentity(keys)?.deviceId ?? '';

  type Adapted = ReturnType<typeof machine.bridge.openSocket>;
  const relay = {
    bytes: [] as Uint8Array[],
    toWorker: undefined as Change | undefined,
    sockets: new Set<{ close: () => void }>(),
  };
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
        relay.sockets.add(ws);
        adapted.onmessage = event => {
          const bytes = new Uint8Array((event.data as ArrayBuffer).slice(0));
          relay.bytes.push(bytes);
          for (const each of relay.toWorker?.(bytes) ?? [bytes]) ws.send(each.slice());
        };
        adapted.onclose = event => ws.close(event.code >= 1000 && event.code < 5000 ? event.code : 1011, event.reason);
      },
      message: (ws, message) => {
        // The edge answers a ping itself; no other text is part of the protocol.
        if (typeof message === 'string') return void (message === 'fy-ping' && ws.send('fy-pong'));
        const bytes = message;
        relay.bytes.push(new Uint8Array(bytes));
        ws.data.adapted?.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      },
      close: ws => {
        relay.sockets.delete(ws);
        if (ws.data.adapted !== undefined) machine.bridge.clientLeaves(ws.data.adapted);
      },
    },
  });
  cleanups.push(() => void server.stop(true));

  // The line between the two. Dead, it carries nothing more either way and tells nobody, not even that a side has gone.
  // `bytesPerSecond`: what the worker sends arrives no faster from now on.
  const line = { dead: false, bytesPerSecond: Number.POSITIVE_INFINITY };
  const wire = createServer(near => {
    const far = connect(server.port ?? 0, '127.0.0.1');
    let sent = Promise.resolve();
    const fromWorker = (bytes: Uint8Array): void => {
      sent = sent.then(async () => {
        for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
          const piece = bytes.subarray(at, at + PIECE_BYTES);
          if (line.bytesPerSecond !== Number.POSITIVE_INFINITY)
            await new Promise(done => setTimeout(done, (piece.length * 1_000) / line.bytesPerSecond));
          if (!line.dead) far.write(piece);
        }
      });
    };
    near.on('data', fromWorker);
    far.on('data', bytes => void (line.dead || near.write(bytes)));
    for (const [from, to] of [[near, far] as const, [far, near] as const]) {
      from.on('error', () => undefined);
      from.on('close', () => void (line.dead || to.destroy()));
    }
    cleanups.push(() => {
      near.destroy();
      far.destroy();
    });
  });
  await new Promise<void>(done => wire.listen(0, '127.0.0.1', done));
  cleanups.push(() => void wire.close());

  const output: string[] = [];
  const start = (): ChildProcess => {
    const child = spawn(process.execPath, ['--preload', PRELOAD, MAIN, 'run', '--offer', options.offer ?? 'terminal'], {
      env: {
        PATH: process.env['PATH'],
        HOME: root,
        FYW_HOME: keys,
        FYW_NAME: 'office-box',
        FYW_TEST_RELAY_PORT: String((wire.address() as AddressInfo).port),
        ...options.env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', chunk => output.push(String(chunk)));
    child.stderr?.on('data', chunk => output.push(String(chunk)));
    cleanups.push(async () => {
      // This very process, which this file started, and only while it still runs.
      if (child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise<'ended'>(done => child.once('exit', () => done('ended')));
      child.kill('SIGTERM');
      const late = setTimeout(() => child.kill('SIGKILL'), 12_000);
      const from = performance.now();
      await gone;
      clearTimeout(late);
      if (performance.now() - from > 11_000) throw new Error('the worker did not stop when it was told to');
    });
    return child;
  };
  const linked = async (): Promise<void> => {
    try {
      await until('the worker offers commands', () => commands.workers().length === 1, 60_000);
    } catch (error) {
      throw new Error(`${(error as Error).message}; the worker said: ${output.join('').slice(-3_000)}`);
    }
  };
  let pressed = 0;
  /** The owner's whole press: the worker's number, the signature over what it says of itself, and the worker's own word. */
  const allow = async (ferret = FERRET, minutes = 60, signer = passkey, allows?: readonly YesAllows[]) => {
    pressed += 1;
    const press = `press${String(pressed).padStart(11, '0')}`;
    const own = await commands.number(worker, press);
    if (own.kind !== 'ok') return own;
    const { kind: _kind, ...said } = own;
    const why = 'Look why it is slow.';
    const asked = { ferret, minutes, why, ...(allows === undefined ? {} : { allows }) };
    const proof = await signer.sign(yesWords({ worker, ...said }, asked));
    const answer = await commands.yes(worker, { press, ...asked, proof });
    if (answer.kind === 'ok') grants.add(ferret);
    return answer;
  };
  let ran = 0;
  const run = (argv: readonly string[], over: { ferret?: string; id?: string; dir?: string } = {}) => {
    ran += 1;
    const heard = { out: '', err: '' };
    const command = commands.run(
      worker,
      { id: `run${String(ran).padStart(13, '0')}`, ferret: FERRET, argv, ...over },
      {
        output: (fd, bytes) => {
          heard[fd === 1 ? 'out' : 'err'] += Buffer.from(bytes).toString();
        },
      },
      () => true,
    );
    return { ...command, heard, all: async (): Promise<RemoteCommandEnd> => await command.ended };
  };
  let child: ChildProcess;
  try {
    child = start();
    if (options.unlinked !== true) await linked();
  } catch (error) {
    await stopAll();
    throw error;
  }
  return {
    allow,
    child: () => child,
    commands,
    grants,
    home: root,
    line,
    linked,
    machine,
    output: () => output.join(''),
    pages,
    relay,
    restart: async () => {
      child = start();
      await linked();
    },
    run,
    stop: stopAll,
    worker,
  };
}

/** Whether a process that wrote its number down still runs (a zombie does not). */
export function runs(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
  } catch {
    return false;
  }
}
