/**
 * THE PROOF for the ACP runner's record file in the Ferret-tail: what the real runner's fold writes for invented events, read
 * by the real Tail host with the halves the build composes, gives the entries each harness's reader shows today (none lost,
 * none doubled), through a restart of the runner and of the host in the middle.
 */
import { describe, expect, test } from 'bun:test';
import { type DrivenClock, fixedClock } from '@ferretry/kernel/testing';
import type { TailRecord } from '@ferretry/core-ferrets/contract';
import { createTailProcess } from '../../../../core/ferrets/tail/lib/process.ts';
import { literalMasker } from '../../../../core/ferrets/tests/unit/daemon/tail/masking.ts';
import { sqliteDouble } from '../../../../core/ferrets/tests/unit/daemon/tail-log/support.ts';
import { memoryFiles } from '../../../../core/ferrets/tests/unit/tail/support.ts';
import { ACP_TOOL_IDS, acpTranscriptEntries, type AcpRecord, RESTART_CUT_OFF } from '../../contract/index.ts';
import { FRESH_VIEW, reduce, type SessionEvent, type SessionView } from '../../daemon/lib/session.ts';
import { transcriptEntries as dshEntries } from '../../../dsh/daemon/lib/transcript.ts';
import { transcriptEntries as ferretryEntries } from '../../../ferretry-harness/daemon/lib/transcript.ts';
import { acpTailImplementation, ferretryAcpTailImplementation } from '../../tail/index.ts';
import { FERRET, world as runnerWorld, until } from '../support/world.ts';

const AT = '2026-05-01T10:00:00.000Z';
const FILE = '/h/state/acp/transcripts/F1.0123456789abcdef.jsonl';
const APP = {
  server: 'weather',
  tool: 'forecast',
  resourceUri: 'ui://weather/forecast',
  sha256: 'a'.repeat(64),
  bytes: 3,
};

const chunk = (text: string, seq: number, kind = 'agent_message_chunk'): SessionEvent => ({
  t: 'update',
  at: AT,
  seq,
  update: { sessionUpdate: kind, content: { type: 'text', text } } as never,
});
const tool = (sessionUpdate: string, seq: number, more: Record<string, unknown>): SessionEvent => ({
  t: 'update',
  at: AT,
  seq,
  update: { sessionUpdate, toolCallId: 'c1', ...more } as never,
});

/** Two turns of invented events, of every kind the fold knows. */
const EVENTS: readonly SessionEvent[] = [
  { t: 'prompt-sent', at: AT, text: 'plant the oak' },
  chunk('musing', 1, 'agent_thought_chunk'),
  chunk('dig', 2),
  chunk('ging', 3),
  tool('tool_call', 4, { title: 'Read soil', kind: 'read', status: 'pending', rawInput: { depth: 2 } }),
  { t: 'asked', at: AT, tool: 'Read soil', labels: ['Allow', 'Deny'] },
  { t: 'chose', at: AT, tool: 'Read soil', label: 'Allow', auto: false },
  { ...tool('tool_call_update', 5, { status: 'completed', rawOutput: 'loam' }), app: APP } as SessionEvent,
  { t: 'compaction', at: AT, seq: 6, compaction: { trigger: 'auto', tokensBefore: 90, tokensAfter: 10 } },
  chunk('planted', 7),
  { t: 'prompt-ended', at: AT, stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3 } },
  { t: 'prompt-sent', at: AT, text: 'plant the oak' },
  { t: 'error', at: AT, message: 'the agent reported an error' },
  { t: 'prompt-ended', at: AT, cause: 'agent-error' },
];

const written = (events: readonly SessionEvent[]): readonly AcpRecord[] => {
  let view: SessionView = FRESH_VIEW;
  return events.flatMap(event => {
    const next = reduce(view, event);
    view = next.view;
    return next.records;
  });
};
const lines = (records: readonly AcpRecord[]): string =>
  records.map(record => `${JSON.stringify({ format: 1, ...record })}\n`).join('');

/** Lets the file reads run, and the log's batch timer fire. */
const catchUp = async (clock: DrivenClock): Promise<void> => {
  for (let turn = 0; turn < 40; turn += 1) {
    await new Promise(resolve => setImmediate(resolve));
    await clock.advance(200);
  }
};

/** The real Tail host (the two ACP halves) over one log and one file, with `crash` for a process that dies with nothing saved. */
function world(format: string, harness = 'kiro') {
  const db = sqliteDouble();
  const files = memoryFiles();
  const clock = fixedClock();
  const proofs: string[] = [];
  const registers: string[] = [];
  let boots = 0;
  const start = () => {
    boots += 1;
    const made = createTailProcess({
      db,
      clock,
      boot: `boot-${boots}`,
      files,
      halves: [acpTailImplementation, ferretryAcpTailImplementation],
      masker: literalMasker(),
      emit: event => registers.push(event.registers),
      send: { deliver: () => true, settled: () => undefined, proof: event => void proofs.push(event.recordId) },
    });
    made.start();
    return made;
  };
  let host = start();
  const old = { stop: () => host.stop().catch(() => undefined) };
  const attach = async (as = harness) => {
    await host.handlers['tails.attach']?.({ ferretId: 'F1', harness: as, file: FILE, format });
    await catchUp(clock);
  };
  return {
    files,
    proofs,
    registers,
    attach,
    crash: async (as = harness) => {
      files.watched.clear();
      // The old process is gone: it must not read the file beside its successor.
      old.stop();
      host = start();
      await attach(as);
    },
    rows: async (): Promise<readonly TailRecord[]> => {
      const read = await host.handlers['tails.read']?.({ ferretId: 'F1', epoch: 1, after: 0 });
      return read?.ok === true ? (read.value as unknown as { records: TailRecord[] }).records : [];
    },
  };
}

/** What each row says: an app-only row has no words of its own, so it is compared by the sentence the reader shows for its app. */
const said = (rows: readonly TailRecord[]) =>
  rows
    .filter(row => row.kind !== 'turn')
    .map(row =>
      row.kind === 'tool-call'
        ? row.tool?.name
        : row.app !== undefined && row.text === undefined
          ? `App from ${row.app.server}: ${row.app.tool}`
          : row.text,
    );

const READERS = [
  ['kiro, copilot, OpenCode, antigravity and registry agents', 'acp-v1', acpTranscriptEntries, 'kiro'],
  ['dsh', 'acp-v1', dshEntries, 'dsh'],
  ['Ferretry’s own agent', 'ferretry-acp-v1', ferretryEntries, 'ferretry-free'],
] as const;

describe('the ACP record file through the real Tail host', () => {
  test('shutdown during a held salt save starts no child after the save completes', async () => {
    const runner = await runnerWorld();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const write = runner.state.write.bind(runner.state);
    runner.state.write = async (...args) => {
      if (args[0] === ACP_TOOL_IDS) {
        entered.resolve();
        await release.promise;
      }
      await write(...args);
    };
    try {
      const starting = runner.runner.start(await runner.spec());
      await entered.promise;
      await runner.runner.shutdown();
      release.resolve();
      expect((await starting).ok).toBe(false);
      expect(runner.started()).toEqual([]);
    } finally {
      release.resolve();
      await runner.runner.shutdown();
      await runner.done();
    }
  });

  test('a new salt is durable before spawn; a lost or unreadable saved salt is replaced with an explicit pairing gap', async () => {
    const runner = await runnerWorld();
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const write = runner.state.write.bind(runner.state);
    runner.state.write = async (...args) => {
      if (args[0] === ACP_TOOL_IDS) {
        writing.resolve();
        await release.promise;
      }
      await write(...args);
    };
    try {
      const starting = runner.runner.start(await runner.spec());
      await writing.promise;
      expect(runner.started()).toEqual([]);
      release.resolve();
      const start = await starting;
      if (!start.ok) throw new Error('fixture refused');
      await runner.runner.deliver(start.value.handle, { text: 'first' });
      await until(async () => (await runner.runner.look(start.value.handle))?.atPrompt === true);
      await runner.runner.stop(start.value.handle, 'now');
      const saved = await runner.state.read(ACP_TOOL_IDS, FERRET);
      expect(saved.ok && saved.value?.salt).toMatch(/^[0-9a-f]{32}$/u);
      for (const damaged of [false, true]) {
        const gapsBefore = (await runner.records()).filter(
          row => row.kind === 'gap' && row.reason === 'tool-ids-reset',
        ).length;
        runner.state.write = async (...args) => {
          if (args[0] === ACP_TOOL_IDS) {
            // A crash after saving the replacement salt must already have a durable explanation for broken earlier pairs.
            const gaps = (await runner.records()).filter(
              row => row.kind === 'gap' && row.reason === 'tool-ids-reset',
            ).length;
            expect(gaps).toBe(gapsBefore + 1);
          }
          await write(...args);
        };
        await runner.state.remove(ACP_TOOL_IDS, FERRET);
        const read = runner.state.read.bind(runner.state);
        runner.state.read = async (...args) => {
          if (args[0] === ACP_TOOL_IDS && damaged) throw new Error('unreadable');
          return await read(...args);
        };
        const next = await runner.runner.start(await runner.spec());
        if (!next.ok) throw new Error('reset refused');
        await runner.runner.deliver(next.value.handle, { text: 'reset' });
        await until(async () => (await runner.runner.look(next.value.handle))?.atPrompt === true);
        await runner.runner.stop(next.value.handle, 'now');
        runner.state.read = read;
        expect((await runner.records()).some(row => row.kind === 'gap' && row.reason === 'tool-ids-reset')).toBe(true);
      }
    } finally {
      release.resolve();
      await runner.runner.shutdown();
      await runner.done();
    }
  });

  test('original tool ids stay distinct and paired through both runner scrubbers, a new Vault mask, restart and the real Tail', async () => {
    const first = 'fixture-id-first-canary';
    const second = 'fixture-id-second-canary';
    const later = 'fixture-id-later-canary';
    const vault: string[] = [first, second];
    const runner = await runnerWorld(undefined, vault);
    const call = (id: string) => ({ update: { sessionUpdate: 'tool_call', toolCallId: id, title: 'fixture' } });
    const result = (id: string) => ({
      update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed', rawOutput: 'ok' },
      meta: { app: APP },
    });
    try {
      const start = await runner.runner.start(
        await runner.spec(
          {
            prompts: [
              [
                call(first),
                call(second),
                call(later),
                { wait: 100 },
                result(first),
                result(second),
                result(later),
                { end: 'end_turn' },
              ],
            ],
          },
          {
            mcpServers: [{ name: 'fixture', command: '/fixture', args: [], env: { ONE: first, TWO: second } }],
          },
        ),
      );
      if (!start.ok) throw new Error('fixture agent refused');
      await runner.runner.deliver(start.value.handle, { text: 'test' });
      await until(async () => (await runner.records()).filter(row => row.kind === 'tool').length === 3);
      vault.push(later);
      await until(async () => (await runner.runner.look(start.value.handle))?.atPrompt === true);
      await runner.runner.stop(start.value.handle, 'now');
      const records = await runner.records();
      const calls = records.filter(row => row.kind === 'tool');
      expect(new Set(calls.map(row => row.id)).size).toBe(3);
      for (const row of calls) expect(row.id).toMatch(/^[0-9a-f]{32}$/u);
      expect(records.filter(row => row.kind === 'tool-update').map(row => row.id)).toEqual(calls.map(row => row.id));
      expect(records.filter(row => row.kind === 'app').map(row => row.id)).toEqual(calls.map(row => row.id));
      expect(JSON.stringify(records)).not.toMatch(/fixture-id/u);
      const tail = world('ferretry-acp-v1', 'ferretry-free');
      tail.files.append(FILE, lines(records));
      await tail.attach();
      const rows = await tail.rows();
      expect(rows.filter(row => row.kind === 'tool-call').map(row => row.tool?.id)).toEqual(calls.map(row => row.id));
      expect(rows.filter(row => row.kind === 'tool-result').map(row => row.tool?.id)).toEqual(
        calls.flatMap(row => [row.id, row.id]),
      );
      const restarted = runner.restarted();
      const again = await restarted.start(await runner.spec({ prompts: [[call(first), { end: 'end_turn' }]] }));
      if (!again.ok) throw new Error('restart refused');
      await restarted.deliver(again.value.handle, { text: 'again' });
      await until(async () => (await restarted.look(again.value.handle))?.atPrompt === true);
      await restarted.stop(again.value.handle, 'now');
      expect((await restarted.records(FERRET, 200)).filter(row => row.kind === 'tool').at(-1)?.id).toBe(calls[0]?.id);
    } finally {
      await runner.runner.shutdown();
      await runner.done();
    }
  });

  for (const [who, format, reader, harness] of READERS) {
    test(`${who}: the entries shown today, through a restart in the middle, none lost and none doubled`, async () => {
      const records = written(EVENTS);
      const half = Math.floor(records.length / 2);
      const text = lines(records.slice(0, half));
      const w = world(format, harness);
      // The host dies while the runner's next line is only half written.
      const next = lines(records.slice(half));
      w.files.append(FILE, `${text}${next.slice(0, 15)}`);
      await w.attach();
      await w.crash();
      w.files.append(FILE, next.slice(15));
      await w.attach();
      await w.crash();
      const entries = await reader(records);
      expect(said(await w.rows())).toEqual(entries.map(entry => entry.text));
    });
  }

  test('a reply that arrives in pieces is one row, and the person’s words prove each send once', async () => {
    const w = world('acp-v1');
    w.files.append(FILE, lines(written(EVENTS)));
    await w.attach();
    const rows = await w.rows();
    expect(rows.filter(row => row.kind === 'assistant-text').map(row => row.text)).toEqual(['digging', 'planted']);
    const asked = rows.filter(row => row.kind === 'user');
    expect(asked).toHaveLength(2);
    expect(w.proofs).toEqual(asked.map(row => row.recordId));
    expect(w.registers.at(-1)).toContain('"idle"');
  });

  test('a runner restarted in the middle of a turn: what it writes of the cut turn follows, nothing is read twice', async () => {
    const w = world('acp-v1');
    const before = written(EVENTS.slice(0, 5));
    w.files.append(FILE, lines(before));
    await w.attach();
    // What the next daemon's runner writes for a turn a restart cut off, then the agent sending a numbered update again.
    const after: readonly AcpRecord[] = [
      { v: 1, at: AT, kind: 'turn', state: 'aborted', cause: 'daemon-restart' },
      { v: 1, at: AT, kind: 'error', message: RESTART_CUT_OFF },
      ...before.filter(record => record.seq !== undefined),
    ];
    w.files.append(FILE, lines(after));
    await w.attach();
    const rows = await w.rows();
    expect(said(rows)).toEqual(['plant the oak', 'digging', 'Read soil', RESTART_CUT_OFF]);
    expect(w.registers.at(-1)).toContain('"exited"');
  });
});

describe('the app-capable format is Ferretry’s own harness’s alone', () => {
  const APP_ROW = { v: 1, at: AT, kind: 'app', id: 'c1', app: APP, seq: 1 } as const satisfies AcpRecord;
  const CALL = {
    v: 1,
    at: AT,
    kind: 'tool',
    id: 'c1',
    title: 'forecast',
    status: 'pending',
  } as const satisfies AcpRecord;
  const COMPACTION = { v: 1, at: AT, kind: 'compaction', trigger: 'auto', seq: 2 } as const satisfies AcpRecord;
  const text = lines([CALL, APP_ROW, COMPACTION]);
  const apps = (rows: readonly TailRecord[]) => rows.filter(row => row.app !== undefined).length;
  const notes = (rows: readonly TailRecord[]) => rows.filter(row => row.kind === 'note').length;

  for (const harness of ['ferretry-free', 'ferretry-strict'])
    test(`${harness} attached with the app format: the app row and the compaction note are there`, async () => {
      const w = world('ferretry-acp-v1', harness);
      w.files.append(FILE, text);
      await w.attach();
      const rows = await w.rows();
      expect([apps(rows), notes(rows)]).toEqual([1, 1]);
    });

  for (const harness of ['kiro', 'copilot', 'opencode', 'dsh', 'antigravity', 'some-registry-agent'])
    test(`${harness} attached with the app format is read as the plain format: no app rows, no compaction note`, async () => {
      const w = world('ferretry-acp-v1', harness);
      w.files.append(FILE, text);
      await w.attach();
      const rows = await w.rows();
      expect([apps(rows), notes(rows)]).toEqual([0, 0]);
      // What a plain reader shows of the same lines.
      expect(said(rows)).toEqual(['forecast']);
    });

  test('a reader restored by name is held to the same rule: the harness that is asking decides, not the saved name', async () => {
    const w = world('ferretry-acp-v1', 'ferretry-free');
    w.files.append(FILE, lines([CALL]));
    await w.attach();
    // The host restarts, and the same file under the same saved name is now asked for by a harness that is not Ferretry's own.
    await w.crash('kiro');
    w.files.append(FILE, lines([APP_ROW]));
    await w.attach('kiro');
    expect(apps(await w.rows())).toBe(0);
    // And the other way: its own harness asking again reads apps again.
    await w.crash('ferretry-free');
    w.files.append(FILE, lines([{ ...APP_ROW, id: 'c2', seq: 3 }]));
    await w.attach('ferretry-free');
    expect(apps(await w.rows())).toBe(1);
  });
});
