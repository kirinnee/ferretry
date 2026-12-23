/**
 * THE TWO PARTS FIT: a transcript on a real disk goes through the real Tail host (the real Claude and Codex translators and the
 * real file reader), the real call-meter client and worker loop and a real rows store (only /proc is made up), and out of the
 * real Usage route comes a CPU and memory figure for that one call. The join is (ferret, file identity, byte offset): if the
 * file token the reader hands Usage, the identity the Tail stamps, or the offset either side counts were not the same, the call
 * would carry no number.
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type FerretId,
  type AccountingTranscriptBytes as HarnessTranscriptBytes,
  type TailRecord,
} from '@ferretry/core-ferrets/contract';
import { openTranscriptBytes, transcriptSourceIdentity } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { FencedPath, SqliteHandle } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import conversation from '@ferretry/plugin-conversation/daemon';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { TimeCallsSchema } from '../../contract/index.ts';
import usage from '../../daemon/index.ts';
import { createTailProcess } from '../../../../core/ferrets/tail/lib/process.ts';
import { nodeTranscriptFiles } from '../../../../core/ferrets/tail/adapters/transcript-files.ts';
import { literalMasker } from '../../../../core/ferrets/tests/unit/daemon/tail/masking.ts';
import { sqliteDouble } from '../../../../core/ferrets/tests/unit/daemon/tail-log/support.ts';
import { claudeTailImplementation } from '../../../claude-code/tail/index.ts';
import { codexTailImplementation } from '../../../codex/tail/index.ts';
import { callMeterClient } from '../../../terminals/daemon/adapters/call-meter/client.ts';
import { serveMeter } from '../../../terminals/daemon/adapters/call-meter/serve.ts';
import type { FromMeter, ToMeter } from '../../../terminals/daemon/adapters/call-meter/wire.ts';
import { RowsStore } from '../../../terminals/daemon/lib/call-meter/rows-store.ts';
import type { MeterReads } from '../../../terminals/daemon/lib/call-meter/meter.ts';
import type { P } from '../../../terminals/daemon/lib/call-meter/rule.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 11, 20, 9);
const stamp = (n: number) => instantFromEpochMs(T0 + n * 1_000);
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const settle = async (ms = 15) => await new Promise(resolve => setTimeout(resolve, ms));

const claudeLines = [
  {
    type: 'user',
    uuid: 'u0',
    sessionId: 's',
    timestamp: stamp(0),
    message: { role: 'user', content: 'Invented brief.' },
  },
  {
    type: 'assistant',
    uuid: 'a1',
    sessionId: 's',
    timestamp: stamp(10),
    message: {
      id: 'req-1',
      model: 'claude-sonnet-5-5',
      role: 'assistant',
      type: 'message',
      content: [{ type: 'tool_use', id: 'fg', name: 'Bash', input: { command: 'bun test' } }],
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 4_000,
        cache_creation_input_tokens: 0,
        cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
      },
    },
  },
  // Claude writes this once permission, hooks and queueing are done, a few ms before the command's own process begins: the meter
  // finds the command by it (the record holds the whole input; only the id and the time leave the translator)
  {
    type: 'call-started',
    sessionId: 's',
    timestamp: instantFromEpochMs(T0 + 10_050),
    toolUseId: 'fg',
    name: 'Bash',
    input: { command: 'bun test' },
  },
  {
    type: 'user',
    uuid: 'u2',
    sessionId: 's',
    timestamp: stamp(130),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'fg', content: 'ok' }] },
  },
];
const codexLines = [
  { timestamp: stamp(0), type: 'session_meta', payload: { id: 'r', model_provider: 'openai' } },
  { timestamp: stamp(2), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
  {
    timestamp: stamp(10),
    type: 'response_item',
    payload: {
      type: 'custom_tool_call',
      status: 'completed',
      call_id: 'c1',
      name: 'exec',
      input: 'const r = await tools.exec_command({"cmd":"bun test","workdir":"/w"});\ntext(r.output);\n',
    },
  },
  {
    timestamp: stamp(130),
    type: 'response_item',
    payload: {
      type: 'custom_tool_call_output',
      call_id: 'c1',
      output: 'Script completed\nWall time 120.0 seconds\nOutput:\n',
    },
  },
  { timestamp: stamp(131), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1' } },
];

const sqlite = (): SqliteHandle => {
  const db = new Database(':memory:');
  return {
    query: <R>(sql: string, params: readonly unknown[] = []) => db.query(sql).all(...(params as never[])) as R[],
    run: (sql, params = []) => ({ changes: db.query(sql).run(...(params as never[])).changes }),
    transaction: fn => db.transaction(fn)(),
    close: () => db.close(),
  };
};

/** The made-up /proc: one command under the agent (pid 1) that has used CPU and memory for as long as the test says. */
function machine() {
  const m = { t: T0 + 10_000, cpu: 0, procs: [] as P[] };
  const agent: P = { pid: 1, start: 5, startMs: 0, ppid: 0, sid: 1, cpu: 0, kids: 0, pages: 1, word: 'other' };
  const reads: MeterReads = {
    clock: () => m.t,
    look: async root => {
      const under = new Set([root.pid]);
      const procs = [agent, ...m.procs].filter(p => under.has(p.pid) || (under.has(p.ppid) && under.add(p.pid)));
      return { at: m.t, procs };
    },
  };
  return { m, reads, agent };
}

async function world() {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'ferretry-meter-fit-')));
  parents.push(parent);
  const home = join(parent, 'fy');
  const folder = join(home, 'state', 'claude-code', 'agent-homes', 'f', 'sessions');
  await mkdir(folder, { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'claude-code', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
    { hardLinkRoots: [] },
  );
  const root = roots.root('agent-homes', { subfolder: 'f/sessions' });
  const paths = new Map<string, FencedPath>();
  const put = async (name: string, lines: readonly object[]) => {
    await writeFile(join(folder, name), `${lines.map(line => JSON.stringify(line)).join('\n')}\n`);
    const resolved = root.resolve(name);
    if (!resolved.ok) throw new Error('fixture path');
    paths.set(name, resolved.value as FencedPath);
    return resolved.value as FencedPath;
  };
  return { folder, root, put };
}

describe('a call goes in through the Tail and its CPU and memory come out of Calls', () => {
  for (const [format, harness, lines, half, wrote] of [
    ['claude', 'claude-code', claudeLines, claudeTailImplementation, 'lead.jsonl'],
    ['codex', 'codex', codexLines, codexTailImplementation, 'rollout.jsonl'],
  ] as const) {
    test(`${format}: the number the meter wrote under the Tail's identity and offset is the one the route shows`, async () => {
      const { folder, root, put } = await world();
      const file = await put(wrote, lines);

      // 1. the real Tail host over the real file
      const clock = fixedClock();
      const host = createTailProcess({
        db: sqliteDouble(),
        clock,
        boot: 'b1',
        files: nodeTranscriptFiles({ roots: [folder] }),
        halves: [half],
        masker: literalMasker(),
        emit: () => undefined,
        send: { deliver: () => true, settled: () => undefined, proof: () => undefined },
      });
      host.start();
      await host.handlers['tails.attach']?.({ ferretId: 'lead', harness, file });
      // the host reads on its own timers: let it, until both records of the call are in its log
      let records: TailRecord[] = [];
      for (let turn = 0; turn < 200 && records.filter(row => row.tool !== undefined).length < 2; turn += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
        await clock.advance(200);
        const read = await host.handlers['tails.read']?.({ ferretId: 'lead', epoch: 1, after: 0 });
        records = read?.ok === true ? (read.value as unknown as { records: TailRecord[] }).records : [];
      }
      const shell = records.filter(row => row.tool !== undefined);
      expect(shell.map(row => row.kind)).toEqual(['tool-call', 'tool-result']);
      const identity = shell[0]?.source?.identity;
      expect(identity).toMatch(/^[0-9a-f]{16}$/u);

      // 2. the real meter client, worker loop and rows store; only /proc is made up
      const { m, reads } = machine();
      let hear: ((message: FromMeter) => void) | undefined;
      const store = new RowsStore(sqlite());
      const serve = serveMeter(reads, store, message => hear?.(message));
      const ticks: (() => void)[] = [];
      let release: ((record: TailRecord) => void) | undefined;
      const queue: TailRecord[] = [];
      const meter = callMeterClient({
        workers: {
          start: () => ({
            post: message => serve(message as ToMeter),
            onMessage: listener => {
              hear = listener as (message: FromMeter) => void;
              return () => undefined;
            },
            onExit: () => () => undefined,
            terminate: async () => undefined,
          }),
        },
        clock: {
          nowMs: () => m.t,
          after: () => () => undefined,
          every: (_, job) => {
            ticks.push(job);
            return () => undefined;
          },
        },
        feed: () => ({
          subscribe: async function* () {
            for (;;) {
              const next = queue.shift() ?? (await new Promise<TailRecord>(resolve => (release = resolve)));
              yield { type: 'record' as const, record: next } as never;
            }
          },
        }),
        identity: async () => '%1:1:5',
        shed: () => false,
        live: async () => ['lead'],
        warn: () => undefined,
      });
      const give = async (record: TailRecord | undefined) => {
        if (record === undefined) throw new Error('fixture record');
        if (release === undefined) queue.push(record);
        else release(record);
        release = undefined;
        await settle();
      };
      await meter.adopt();
      await settle();

      // the command starts when its call is heard, uses CPU for two minutes of the made-up machine, and its result is heard
      await give(shell[0]);
      m.procs.push({
        pid: 50,
        start: 50,
        startMs: m.t + 100,
        ppid: 1,
        sid: 50,
        cpu: 0,
        kids: 0,
        pages: 100,
        word: 'other',
      });
      for (let second = 1; second <= 120; second += 1) {
        m.t += 1_000;
        (m.procs[0] as { cpu: number }).cpu = second * 90; // 90 ticks a second: 0.9 of a core
        ticks[0]?.();
        await settle(2);
      }
      m.procs = [];
      await give(shell[1]);
      m.t += 12_000;
      ticks[0]?.();
      await settle(30);

      // 3. the real reader and the real route, over the same file opened as the reader opens it
      const fake = new FakeFerrets();
      fake.add({ id: ferretId('lead'), harness, state: 'stopped', login: 'work', createdAt: stamp(0) });
      const ferrets = Object.assign(fake, {
        reading: async (id: FerretId) =>
          ({
            // the harness adds the ferret's own facts to the byte handle; the file token is the reader's own
            transcriptBytes: async (): Promise<HarnessTranscriptBytes | undefined> => {
              const opened =
                id === ('lead' as FerretId) ? await openTranscriptBytes(root, file, format, sha) : undefined;
              return opened === undefined ? undefined : { ...opened, ownerCreatedAt: stamp(0), spendFromOffset: 0 };
            },
          }) as never,
      });
      const logins = fakeLogins([sampleLogin('work')]);
      const h = await testHost({
        plugins: [conversation, usage],
        clock: fixedClock(stamp(1_000)),
        fakes: { ferrets, logins, vault: new FakeVault(), asks: new StubAsksV2(), mailbox: new FakeMailbox() },
        uses: { terminals: { callMeter: meter } },
      });
      const answer = TimeCallsSchema.parse((await h.request('GET', '/v1/ferrets/lead/time/calls')).json());
      expect(answer.status).toBe('read');
      expect(answer.slowest).toHaveLength(1);
      expect(answer.slowest[0]?.ms).toBe(120_000);
      // the place the Time fold gives the call IS the place the Tail stamped on the call's record
      expect(answer.slowest[0]?.offset).toBe(shell[0]?.source?.offset);
      expect(answer.meter).toEqual({ state: 'on' });
      expect(answer.slowest[0]?.reading).toMatchObject({ how: 'seen', why: null });
      expect(answer.slowest[0]?.reading?.cpuMs).toBeGreaterThan(100_000);
      expect(answer.slowest[0]?.reading?.peakBytes).toBe(100 * 4_096);
      expect(answer.heaviest).toHaveLength(1);
      expect(answer.tools[0]).toMatchObject({ read: 1, cpuMs: answer.slowest[0]?.reading?.cpuMs });
      // the key both sides used: the identity the Tail stamped IS what the reader's token is cut down to
      const bytes = await openTranscriptBytes(root, file, format, sha);
      expect(transcriptSourceIdentity(bytes?.file)).toBe(identity);
      await bytes?.close();
      await h.stop();
      meter.close();
      await host.stop();
    });
  }
});
