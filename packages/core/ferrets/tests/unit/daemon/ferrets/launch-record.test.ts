import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { describe, expect, test } from 'bun:test';
import type { InstructionEntry } from '@ferretry/kernel/contract';
import { type Instant, instantFromEpochMs, ok } from '@ferretry/std';
import type { FerretId, FerretRecord, LaunchRecord, RulesRead } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { launchRecordOf } from '../../../../daemon/lib/ferrets/launch-record.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/** What a launch loaded, as names and sizes: never a text, never a configuration value. */

const BOARD: InstructionEntry = { plugin: 'board' as never, id: 'board', text: 'rules é', when: { role: 'any' } };

describe('launchRecordOf', () => {
  test('names every kind of part with its size and keeps no text', () => {
    const record = launchRecordOf({
      at: T0,
      instructions: [BOARD],
      parts: [
        { kind: 'mcp', name: 'demo-server', config: { command: 'demo', env: { TOKEN: '${secret:DEMO}' } } },
        { kind: 'skill', name: 'demo-skill', path: fenced('/work/skills/demo') },
        { kind: 'skill', name: 'no-path' },
        { kind: 'instruction', id: 'extra', text: 'abc' },
        { kind: 'compact', at: 100 },
        { kind: 'env', env: { A: 'b' } },
      ],
      files: [{ name: 'CLAUDE.md', bytes: 1200 }],
      prompt: 'Do the demo task',
    });
    expect(record.at).toBe(T0);
    expect(record.entries).toEqual([
      { kind: 'instruction', name: 'board', bytes: 8 },
      {
        kind: 'mcp',
        name: 'demo-server',
        bytes: JSON.stringify({ command: 'demo', env: { TOKEN: '${secret:DEMO}' } }).length,
      },
      { kind: 'skill', name: 'demo-skill', source: '/work/skills/demo', bytes: null },
      { kind: 'skill', name: 'no-path', bytes: null },
      { kind: 'instruction', name: 'extra', bytes: 3 },
      { kind: 'instruction-file', name: 'CLAUDE.md', source: 'CLAUDE.md', bytes: 1200 },
      { kind: 'brief', name: 'Assigned task', bytes: 16 },
    ]);
    expect(JSON.stringify(record)).not.toContain('rules');
    expect(JSON.stringify(record)).not.toContain('secret');
  });

  test('a repeated part is one entry, an empty brief is none and the list is bounded', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ kind: 'skill' as const, name: `s${String(i)}` }));
    const record = launchRecordOf({
      at: T0,
      instructions: [BOARD, BOARD],
      parts: many,
      files: [],
      prompt: '',
    });
    expect(record.entries).toHaveLength(200);
    expect(record.entries.filter(entry => entry.name === 'board')).toHaveLength(1);
    expect(record.entries.some(entry => entry.kind === 'brief')).toBe(false);
  });

  test('a configuration JSON cannot state has no size, never a made-up zero', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const record = launchRecordOf({
      at: T0,
      instructions: [],
      parts: [
        { kind: 'mcp', name: 'loop', config: circular as never },
        { kind: 'mcp', name: 'undef', config: undefined as never },
      ],
      files: [],
      prompt: undefined,
    });
    expect(record.entries.map(entry => entry.bytes)).toEqual([null, null]);
  });
});

/** A clock that moves a second on every read, and a harness that reads it once while it comes up (the resume takes time). */
function slowStart() {
  const clock = { ms: 1_794_052_800_000, upAt: 0 };
  class SlowHarness extends FakeHarness {
    override async resume(...args: Parameters<FakeHarness['resume']>): ReturnType<FakeHarness['resume']> {
      clock.ms += 60_000;
      clock.upAt = clock.ms;
      return await super.resume(...args);
    }
  }
  const now = (): Instant => {
    clock.ms += 1_000;
    return instantFromEpochMs(clock.ms);
  };
  return { clock, harness: new SlowHarness('claude-code'), now };
}

function fixture(
  records: readonly FerretRecord[],
  failWrite: () => boolean,
  slow?: ReturnType<typeof slowStart>,
  failRules = () => false,
) {
  const rules = new Map<FerretId, RulesRead>();
  const kept = new Map<FerretId, LaunchRecord>();
  const forgotten: FerretId[] = [];
  const ports: FerretsPorts = {
    now: slow?.now ?? (() => T0),
    newId: () => ferretId('f1'),
    newName: () => 'fern1',
    save: async () => {},
    saveTokens: async () => {},
    harness: key => (key === 'claude-code' ? (slow?.harness ?? new FakeHarness('claude-code')) : undefined),
    harnessKeys: () => ['claude-code'],
    runner: () => new FakeRunner(),
    decide: async () => ({ allow: true }),
    launchParts: () => [],
    sitrepSources: () => [],
    instructions: () => [BOARD],
    folder: path => ok(fenced(path)),
    changed: () => {},
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
    launchRecord: {
      write: async (ferret, record) => {
        if (failWrite()) throw new Error('disk full');
        kept.set(ferret, record);
      },
      forget: async ferret => {
        forgotten.push(ferret);
        kept.delete(ferret);
      },
      rules: async (ferret, read) => {
        if (failRules()) throw new Error('disk full');
        rules.set(ferret, read);
      },
      files: async () => {
        if (failWrite()) throw new Error('unreadable');
        return [{ name: 'AGENTS.md', bytes: 40 }];
      },
    },
  };
  return {
    kept,
    rules,
    forgotten,
    service: new FerretsService(new FerretRegistry(records), new FerretTokenDirectory(), ports),
  };
}

const stopped: FerretRecord = {
  format: 1,
  id: ferretId('old'),
  name: 'old',
  role: 'lead',
  mode: 'auto',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'stopped',
  harnessConversation: 'conv-1',
  createdAt: T0,
  stateAt: T0,
};

describe('a launch writes what it loaded', () => {
  test("the launch boundary is taken before the harness starts, so a resumed call made while it comes up is this launch's", async () => {
    const slow = slowStart();
    const f = fixture([stopped], () => false, slow);
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    if (!resumed.ok) throw new Error(resumed.error.reason);
    const at = f.kept.get(ferretId('old'))?.at;
    if (at === undefined) throw new Error('no record');
    // A call made the moment the harness is up (before the record is written) must not fall below the boundary.
    expect(Date.parse(at)).toBeLessThan(slow.clock.upAt);
  });

  test('the fingerprints of its rules carry the instant of the same launch; where they cannot be written the ferret starts and keeps its record', async () => {
    const id = ferretId('old');
    const launched = async (full: boolean) => {
      const f = fixture(
        [stopped],
        () => false,
        slowStart(),
        () => full,
      );
      f.rules.set(id, { at: T0, rules: [] });
      const resumed = await f.service.resume(id, undefined, { origin: PERSON_ORIGIN });
      if (!resumed.ok) throw new Error(resumed.error.reason);
      expect(f.forgotten).toEqual([]);
      return { at: f.kept.get(id)?.at, read: f.rules.get(id) };
    };
    const written = await launched(false);
    expect(written.read).toMatchObject({ at: written.at, rules: [{ name: 'board' }] });
    const refused = await launched(true);
    expect(refused.at).toBeDefined();
    // What is left is of the launch before this one: its instant does not fit, so nobody counts it.
    expect(refused.read?.at).toBe(T0);
    expect(refused.at).not.toBe(T0);
  });

  test('a launch whose write lands records its sections and files', async () => {
    const f = fixture([stopped], () => false);
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    if (!resumed.ok) throw new Error(resumed.error.reason);
    expect(f.kept.get(ferretId('old'))?.entries.map(entry => `${entry.kind}:${entry.name}`)).toEqual([
      'instruction:board',
      'instruction-file:AGENTS.md',
    ]);
    expect(f.forgotten).toEqual([]);
  });

  test("a failing write leaves no record: the previous launch's is forgotten and the launch still succeeds", async () => {
    const f = fixture([stopped], () => true);
    f.kept.set(ferretId('old'), { at: T0, entries: [{ kind: 'brief', name: 'Assigned task', bytes: 1 }] });
    const resumed = await f.service.resume(ferretId('old'), undefined, { origin: PERSON_ORIGIN });
    if (!resumed.ok) throw new Error(resumed.error.reason);
    expect(f.forgotten).toEqual([ferretId('old')]);
    expect(f.kept.has(ferretId('old'))).toBe(false);
  });
});
