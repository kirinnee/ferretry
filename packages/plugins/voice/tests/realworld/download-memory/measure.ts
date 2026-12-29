/**
 * MANUAL RIG (never in CI: not a `*.test.ts`): does a download make the daemon's memory grow?
 *
 * One case per process, so no case sees another's memory. A local file server (`serve.ts`, a child process) sends a pinned file of
 * `MIB` mebibytes as fast as the reader takes it (`NET_MBPS=0`) or at `NET_MBPS` megabytes a second; the reader is either plain
 * `fetch` (`raw`) or the daemon's own `installFiles` (`install`) whose file store takes `SINK_MBPS` megabytes a second (0: as fast as it can).
 * The process's PRIVATE memory (`RssAnon` of /proc/self/status: files mapped into it are not counted) is read every 500 ms.
 *
 *   bun measure.ts <raw|letgo|parts|install|host|wheel> [MIB=600] [NET_MBPS=0] [SINK_MBPS=0]
 *
 * `letgo` is `raw` that gives each chunk's memory back by hand when it has been read. `host` is `install` through the REAL voice host: a child
 * process that writes the file into a folder of the rig's own, as Ferretry does it. `wheel` installs Google's REAL library that way (about 40 MB
 * from the network, for this machine's target). `parts` asks for `PIECE_MIB` (4) at a time and reads each to its end before it asks for the next. `URL_REAL` reads that address instead of
 * the local server (`raw` and `parts` only; nothing is checked). After the last byte the memory is read again 1, 5 and 20 seconds later:
 * growth that is given back and growth that stays are two different faults.
 *
 * It prints one `DLMEM|...` line: the memory before, the highest, and the growth, and ends with exit 1 when the growth is over `GOAL_MIB`
 * (100: the goal of the piece "a download does not grow Ferretry"). Linux only (it reads /proc).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@ferretry/kernel/testing';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { installFiles } from '../../../daemon/lib/engine/installer.ts';
import { googleTargetFor } from '../../../daemon/lib/google/catalog.ts';
import { installLibrary } from '../../../daemon/lib/google/install.ts';
import type { EngineFilesPort, HttpPort } from '../../../daemon/lib/engine/ports.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';
import { BLOCK_BYTES, block } from './serve.ts';

const GOAL_MIB = 100;
const [mode = 'raw', mibArg = '600', netArg = '0', sinkArg = '0'] = process.argv.slice(2);
const MIB = Number(mibArg);
const NET_MBPS = Number(netArg);
const SINK_MBPS = Number(sinkArg);
const PIECE = Number(process.env.PIECE_MIB ?? '4') * 1_048_576;
const REAL = process.env.URL_REAL;
/** Live objects held through the whole run, in MiB: Ferretry is no empty program, and the collector's patience grows with what is alive. */
const HELD_MIB = Number(process.env.HELD_MIB ?? '0');
const held: string[][] = [];
for (let at = 0; at < HELD_MIB * 16; at += 1)
  held.push(Array.from({ length: 512 }, (_, n) => `${String(at)}-${String(n)}-${'x'.repeat(90)}`.slice(0)));

/** Private memory of this process in MiB (what Ferretry is charged for, without mapped files). */
function anonMiB(): number {
  const status = readFileSync('/proc/self/status', 'utf8');
  const line = /^RssAnon:\s+(\d+) kB/m.exec(status);
  return line === null ? 0 : Math.round((Number(line[1]) / 1024) * 10) / 10;
}

const mebi = (bytes: number): number => Math.round((bytes / 1_048_576) * 10) / 10;

async function startServer(): Promise<{ readonly port: number; readonly stop: () => void }> {
  const child = Bun.spawn(['bun', `${import.meta.dir}/serve.ts`], { stdout: 'pipe', stderr: 'inherit' });
  const reader = child.stdout.getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('the rig server ended before it said its port');
    text += new TextDecoder().decode(value);
    const found = /PORT (\d+)/.exec(text);
    if (found !== null) return { port: Number(found[1]), stop: () => child.kill() };
  }
}

/** The SHA-256 of the pattern file of `blocks` blocks, made one block at a time. */
function patternSha(blocks: number): string {
  const hash = createHash('sha256');
  const pattern = block();
  for (let at = 0; at < blocks; at += 1) hash.update(pattern);
  return hash.digest('hex');
}

/** Waits as long as `bytes` take at `mbps` megabytes a second since `started` (0: no wait). */
async function pace(started: number, total: number, mbps: number): Promise<void> {
  if (mbps <= 0) return;
  const due = started + (total / (mbps * 1_000_000)) * 1000;
  const wait = due - performance.now();
  if (wait > 1) await Bun.sleep(wait);
}

async function main(): Promise<void> {
  const server = await startServer();
  const blocks = Math.floor((MIB * 1_048_576) / BLOCK_BYTES);
  const bytes = blocks * BLOCK_BYTES;
  const sha = patternSha(blocks);
  const url =
    REAL ?? `http://127.0.0.1:${String(server.port)}/${String(MIB)}${NET_MBPS > 0 ? `?mbps=${String(NET_MBPS)}` : ''}`;
  Bun.gc(true);
  await Bun.sleep(500);
  const begun = performance.now();
  const before = anonMiB();
  let highest = before;
  let received = 0;
  let chunks = 0;
  let shared = 0;
  const rows: string[] = [];
  const watcher = setInterval(() => {
    const now = anonMiB();
    if (now > highest) highest = now;
    rows.push(`${String(rows.length / 2)}s ${String(now)} MiB, ${String(mebi(received))} MiB received`);
  }, 500);
  try {
    if (mode === 'raw' || mode === 'letgo') {
      const response = await fetch(url);
      const started = performance.now();
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) {
        received += chunk.byteLength;
        chunks += 1;
        if (chunk.byteLength !== chunk.buffer.byteLength) shared += 1;
        await pace(started, received, SINK_MBPS);
        if (mode === 'letgo') chunk.buffer.transfer(0);
      }
    } else if (mode === 'parts') {
      const started = performance.now();
      for (let at = 0, whole = REAL === undefined ? bytes : Number.POSITIVE_INFINITY; at < whole; at += PIECE) {
        const response = await fetch(url, { headers: { range: `bytes=${String(at)}-${String(at + PIECE - 1)}` } });
        if (response.status !== 206) throw new Error(`no part: the server said ${String(response.status)}`);
        whole = Number(response.headers.get('content-range')?.split('/')[1]);
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          received += chunk.byteLength;
          await pace(started, received, SINK_MBPS);
        }
      }
    } else {
      const file: EngineFile = { role: 'rig', label: 'the rig file', url, bytes, sha256: sha };
      const http: HttpPort = { request: async (target, init) => await fetch(target, { ...init, redirect: 'manual' }) };
      const real = mode === 'host' || mode === 'wheel';
      const root = real ? mkdtempSync(join(tmpdir(), 'download-memory-')) : '';
      if (real) mkdirSync(join(root, 'speech'));
      const host = real
        ? new VoiceHost({ spawn: processSpawn(), clock: fixedClock(), command: voiceHostCommand() })
        : undefined;
      const files: EngineFilesPort = {
        size: async () => undefined,
        verify: async () => [],
        put: async (wanted, chunks) => {
          if (host !== undefined) {
            await host.bulk.put(
              { dir: root, name: 'speech/model', bytes: wanted.bytes, sha256: wanted.sha256 },
              chunks,
            );
            return;
          }
          const hash = createHash('sha256');
          const started = performance.now();
          let seen = 0;
          for await (const chunk of chunks) {
            hash.update(chunk);
            seen += chunk.byteLength;
            await pace(started, seen, SINK_MBPS);
          }
          if (hash.digest('hex') !== sha) throw new Error('the rig file was not the pattern');
        },
        remove: async () => undefined,
        freeBytes: async () => undefined,
      };
      const count = (size: number): void => {
        received += size;
      };
      if (mode === 'wheel') {
        const library = googleTargetFor(process.platform, process.arch)?.library;
        if (library === undefined) throw new Error('Google has no library for this machine');
        await installLibrary(http, files, count, library);
      } else await installFiles(http, files, count, [file]);
      await host?.terminate();
      if (root !== '') rmSync(root, { recursive: true, force: true });
    }
  } finally {
    clearInterval(watcher);
    server.stop();
  }
  const seconds = Math.round((performance.now() - begun) / 100) / 10;
  // The last look counts too: work that blocks this thread is not seen by the watcher.
  const last = anonMiB();
  highest = Math.max(highest, last);
  const later: string[] = [`0s ${String(last)}`];
  let waited = 0;
  for (const at of [1, 5, 20]) {
    await Bun.sleep((at - waited) * 1000);
    waited = at;
    later.push(`${String(at)}s ${String(anonMiB())}`);
  }
  Bun.gc(true);
  await Bun.sleep(1000);
  if (held.length !== HELD_MIB * 16) throw new Error('the held objects are gone');
  later.push(`collected ${String(anonMiB())}`);
  const growth = Math.round((highest - before) * 10) / 10;
  for (const row of rows.filter((_, at) => at % 4 === 0).slice(0, 40)) console.log(`DLROW|${mode}|${row}`);
  console.log(
    `DLMEM|${mode}|file=${String(MIB)} MiB|net=${NET_MBPS > 0 ? `${String(NET_MBPS)} MB/s` : 'as fast as it goes'}|sink=${SINK_MBPS > 0 ? `${String(SINK_MBPS)} MB/s` : 'as fast as it goes'}|before=${String(before)} MiB|highest=${String(highest)} MiB|after the last byte: ${later.join(', ')} MiB|took ${String(seconds)} s|chunks ${String(chunks)}, ${String(shared)} of them part of a bigger buffer|growth=${String(growth)} MiB|${growth <= GOAL_MIB ? 'WITHIN' : 'OVER'} the goal of ${String(GOAL_MIB)} MiB`,
  );
  process.exit(growth <= GOAL_MIB ? 0 : 1);
}

await main();
