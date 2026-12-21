/**
 * The readers of a Copilot ferret's own route, over the REAL state port and session store in a temp folder: a ferret whose
 * launch bound a session reads its `events.jsonl`; a ferret with no binding reads the ACP runner's record and draft; and with no
 * ACP runner on the daemon every ferret reads as a pane ferret.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor, state } from '@ferretry/kernel/host';
import type { AcpApi, AcpRecord } from '@ferretry/plugin-acp/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { COPILOT_SESSIONS } from '../../contract/index.ts';
import { routedReaders } from '../../daemon/adapters/routed-readers.ts';
import { sessionStore } from '../../daemon/adapters/session-store.ts';

const SESSION = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
const pane = 'f-pane' as FerretId;
const runner = 'f-acp' as FerretId;
const line = (value: unknown): string => JSON.stringify(value);

const EVENTS = [
  line({
    id: 'e1',
    type: 'session.start',
    timestamp: '2026-11-28T08:00:00.000Z',
    data: { sessionId: SESSION, context: { cwd: '/w' } },
  }),
  line({ id: 'e2', type: 'user.message', timestamp: '2026-11-28T08:00:01.000Z', data: { content: 'pane hello' } }),
  line({
    id: 'e3',
    type: 'assistant.message',
    timestamp: '2026-11-28T08:00:02.000Z',
    data: { content: 'pane answer' },
  }),
  line({
    id: 'e4',
    type: 'assistant.usage',
    timestamp: '2026-11-28T08:00:02.100Z',
    data: { model: 'claude-sonnet-5.5', inputTokens: 100, outputTokens: 10 },
  }),
].join('\n');

const RECORDS: readonly AcpRecord[] = [
  { v: 1, at: '2026-12-17T09:00:01.000Z', kind: 'user', text: 'acp hello' },
  { v: 1, at: '2026-12-17T09:00:02.000Z', kind: 'assistant', text: 'acp answer' },
  { v: 1, at: '2026-12-17T09:00:03.000Z', kind: 'usage', inputTokens: 7, outputTokens: 3 },
];

/** A stand-in ACP runner: its record and its live draft are what an unbound ferret reads. */
const runnerApi = {
  records: async (_ferret: string, limit: number) => RECORDS.slice(-limit),
  draft: (ferret: string) => (ferret === runner ? { id: 'd1', text: 'acp draft' } : undefined),
} as unknown as AcpApi;

const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world(acp: AcpApi | undefined) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-copilot-routed-'));
  worlds.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/copilot/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/copilot', 'state/copilot/agent-homes'])
    await chmod(join(home, folder), 0o700);
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'copilot' }, ['agent-homes']);
  const kernel = {
    roots: rootsPortFor(
      fs,
      { home, plugin: 'copilot', worktrees: join(parent, 'worktrees') },
      ['agent-homes'],
      () => undefined,
      {
        hardLinkRoots: [],
      },
    ),
    state: state.createStatePort({
      home,
      pluginId: 'copilot',
      files: [COPILOT_SESSIONS],
      fs: state.createNodeHostFs(),
    }),
    clock: {
      now: () => instantFromEpochMs(Date.parse('2026-11-28T08:00:00Z')),
      nowMs: () => Date.parse('2026-11-28T08:00:00Z'),
      after: () => () => undefined,
      sleep: async () => undefined,
    },
    redaction: { read: async (fn: (scope: { text(s: string): string }) => unknown) => await fn({ text: s => s }) },
  } as unknown as KernelPorts;
  const sessions = sessionStore(kernel);
  const file = join(home, 'state/copilot/agent-homes', pane, 'session-state', SESSION, 'events.jsonl');
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, EVENTS);
  await sessions.bind(pane, SESSION);
  return { readers: routedReaders(kernel, sessions, () => acp), sessions };
}

const texts = (entries: readonly { readonly text?: string }[]) => entries.map(entry => entry.text);

async function followAll(
  readers: Awaited<ReturnType<typeof world>>['readers'],
  ferret: FerretId,
  count: number,
): Promise<readonly (string | undefined)[]> {
  const signal = new AbortController();
  const seen: (string | undefined)[] = [];
  for await (const entry of readers.transcript.follow(ferret, signal.signal)) {
    seen.push(entry.text);
    if (seen.length === count) signal.abort();
    if (signal.signal.aborted) break;
  }
  return seen;
}

/** A reader the routed set must have: a missing one fails the test instead of skipping it. */
const need = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('the routed readers have no tailFile');
  return value;
};

describe('a ferret whose launch bound a Copilot session', () => {
  test('reads its own events file even when an ACP runner is present', async () => {
    const { readers, sessions } = await world(runnerApi);
    const own = await sessions.transcript.read(pane);
    expect(texts(await readers.transcript.read(pane))).toEqual(texts(own));
    expect(texts(own)).toContain('pane answer');
    expect(texts(own)).not.toContain('acp answer');
    const first = own[0];
    if (first === undefined) throw new Error('no entry');
    expect((await readers.transcript.find(pane, first.id))?.text).toBe(first.text);
    expect(await followAll(readers, pane, own.length)).toEqual(texts(own));
    expect(await readers.usage.turns(pane)).toEqual(await sessions.usage.turns(pane));
    expect(await readers.replyDraft?.(pane, new AbortController().signal)).toEqual(await sessions.draft(pane));
  });
});

describe('a ferret with no binding', () => {
  test('reads the ACP runner record, usage and live draft', async () => {
    const { readers } = await world(runnerApi);
    const entries = await readers.transcript.read(runner);
    expect(texts(entries)).toEqual(['acp hello', 'acp answer']);
    const answer = entries[1];
    if (answer === undefined) throw new Error('no entry');
    expect((await readers.transcript.find(runner, answer.id))?.text).toBe('acp answer');
    expect(await followAll(readers, runner, 2)).toEqual(['acp hello', 'acp answer']);
    const turns = await readers.usage.turns(runner);
    expect(turns.length).toBeGreaterThan(0);
    expect(await readers.replyDraft?.(runner, new AbortController().signal)).toEqual({ id: 'd1', text: 'acp draft' });
  });

  test('reads as a pane ferret when the daemon has no ACP runner: no binding is the pane refusal, not a guess', async () => {
    const { readers } = await world(undefined);
    await expect(readers.transcript.read(runner)).rejects.toThrow('Copilot has no proved session for this ferret');
    expect(texts(await readers.transcript.read(pane))).toContain('pane answer');
  });
});

describe('the file the Tail reads for a ferret, by its own route and never both', () => {
  const withRecordFile = (): AcpApi =>
    ({
      ...(runnerApi as unknown as Record<string, unknown>),
      recordFile: async (ferret: string) => (ferret === runner ? '/runner/record.jsonl' : undefined),
      written: async () => undefined,
    }) as unknown as AcpApi;

  test('a bound ferret reads its own events file, even with an ACP runner present', async () => {
    const { readers, sessions } = await world(withRecordFile());
    const stamp = await sessions.stamp(pane);
    expect(stamp).toBeDefined();
    const tail = await need(readers.tailFile)(pane);
    expect(tail).toEqual({ file: stamp?.file ?? '' });
    expect(tail?.file.endsWith(`${SESSION}/events.jsonl`)).toBe(true);
  });

  test('a ferret with no binding and no session of its own has no file to tail', async () => {
    const { readers } = await world(undefined);
    expect(await need(readers.tailFile)(runner)).toBeUndefined();
  });

  test('an unbound ferret on the ACP runner reads the runner record and can wait for its writes', async () => {
    const { readers } = await world(withRecordFile());
    const tail = await need(readers.tailFile)(runner);
    expect(tail?.file).toBe('/runner/record.jsonl');
    await expect(tail && 'settled' in tail ? tail.settled?.() : undefined).resolves.toBeUndefined();
    // A runner that has no record for the ferret says nothing.
    expect(await need(readers.tailFile)('f-other' as FerretId)).toBeUndefined();
  });
});
