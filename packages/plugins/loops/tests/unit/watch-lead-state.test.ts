import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { leadAliveOf, leadModeOf, leadWallsOf, lineageHolds } from '../../daemon/lib/watch/lead-state.ts';

const lead = 'oak' as FerretId;
const command = { probe: { kind: 'command', target: 'true', timeoutSec: 10 } } as const;
type Drift = 'current' | 'mode' | 'other' | 'unknown' | undefined;

/** A lead with a runtime named `rt`; the catalog lists one runtime whose fixed layer says `permissions`. */
const modeOf = (options: {
  readonly record?: { runtime?: string } | undefined;
  readonly catalog?: readonly { name: string; id: string; fixedLayer?: { agentPermissions?: string } }[] | undefined;
  readonly drift?: Drift | 'no-port' | 'throws';
}) =>
  leadModeOf(
    {
      get: async () => options.record as never,
      ...(options.drift === 'no-port'
        ? {}
        : {
            launchDrift: async () => {
              if (options.drift === 'throws') throw new Error('harness gone');
              return options.drift as never;
            },
          }),
    },
    () => (options.catalog === undefined ? undefined : ({ catalog: async () => options.catalog } as never)),
    () => undefined,
  )(lead, command);

const skip = [{ name: 'free-rt', id: 'r-1', fixedLayer: { agentPermissions: 'skip' } }];

describe('the lead mode a self-started watch rests on', () => {
  test('nothing to read (no runtimes, no record, no runtime named, runtime not in the catalog) is not known', async () => {
    expect(await modeOf({ record: { runtime: 'free-rt' }, catalog: undefined })).toBe('unknown');
    expect(await modeOf({ record: undefined, catalog: skip })).toBe('unknown');
    expect(await modeOf({ record: {}, catalog: skip })).toBe('unknown');
    expect(await modeOf({ record: { runtime: 'other-rt' }, catalog: skip })).toBe('unknown');
  });

  test('a runtime that does not run unasked (Auto, a mode that asks, no fixed layer) asks', async () => {
    const asks = [
      { name: 'auto-rt', id: 'r-2', fixedLayer: { agentPermissions: 'auto' } },
      { name: 'bare-rt', id: 'r-3' },
    ];
    expect(await modeOf({ record: { runtime: 'auto-rt' }, catalog: asks, drift: 'current' })).toBe('ask');
    expect(await modeOf({ record: { runtime: 'r-3' }, catalog: asks, drift: 'current' })).toBe('ask');
  });

  test('a runtime that runs unasked is free while the ferret still runs with that mode (found by name or by id)', async () => {
    expect(await modeOf({ record: { runtime: 'free-rt' }, catalog: skip, drift: 'current' })).toBe('free');
    expect(await modeOf({ record: { runtime: 'r-1' }, catalog: skip, drift: 'other' })).toBe('free');
  });

  test('a changed permission mode asks; where nobody can say how it was launched, only a restart helps', async () => {
    expect(await modeOf({ record: { runtime: 'free-rt' }, catalog: skip, drift: 'mode' })).toBe('ask');
    expect(await modeOf({ record: { runtime: 'free-rt' }, catalog: skip, drift: 'unknown' })).toBe('restart');
    expect(await modeOf({ record: { runtime: 'free-rt' }, catalog: skip, drift: 'no-port' })).toBe('restart');
  });

  test('a read that fails is not known (never a yes)', async () => {
    expect(await modeOf({ record: { runtime: 'free-rt' }, catalog: skip, drift: 'throws' })).toBe('unknown');
  });
});

const lookMode = (setting: 'on' | 'ask' | 'off' | 'unknown' | 'throws' | 'no-port' | 'no-pulls') =>
  leadModeOf(
    { get: async () => undefined },
    () => undefined,
    () =>
      setting === 'no-pulls'
        ? undefined
        : setting === 'no-port'
          ? {}
          : {
              lookSetting: async () => {
                if (setting === 'throws') throw new Error('book gone');
                return setting;
              },
            },
  )(lead, { probe: { kind: 'github', target: 'acme/oak#12', timeoutSec: 10 } });

describe('the lead mode of a watch that reads GitHub through the account', () => {
  test('the person’s setting for reading decides, not the ferret’s mode: On is free, Ask or Off asks, anything else is not known', async () => {
    expect(await lookMode('on')).toBe('free');
    expect(await lookMode('ask')).toBe('ask');
    expect(await lookMode('off')).toBe('ask');
    expect(await lookMode('unknown')).toBe('unknown');
    expect(await lookMode('no-port')).toBe('unknown');
    expect(await lookMode('no-pulls')).toBe('unknown');
  });

  test('a setting that cannot be read is not known (never a yes)', async () => {
    expect(await lookMode('throws')).toBe('unknown');
  });
});

const aliveOf = (options: {
  readonly record?: { state: string; cause?: { kind: string } } | undefined;
  readonly roster?: boolean | 'no-port' | 'throws';
}) =>
  leadAliveOf({
    get: async () => options.record as never,
    ...(options.roster === 'no-port'
      ? {}
      : {
          rosterComplete: async () => {
            if (options.roster === 'throws') throw new Error('roster failed');
            return options.roster === true;
          },
        }),
  })(lead);

describe('whether the lead of a self-started watch is there', () => {
  test('a ferret that is gone is over only when the roster is complete; otherwise not known', async () => {
    expect(await aliveOf({ record: undefined, roster: true })).toBe('ended');
    expect(await aliveOf({ record: undefined, roster: false })).toBe('unknown');
    expect(await aliveOf({ record: undefined, roster: 'no-port' })).toBe('unknown');
  });

  test('a ferret in any state but stopped is alive', async () => {
    expect(await aliveOf({ record: { state: 'working' }, roster: true })).toBe('alive');
    expect(await aliveOf({ record: { state: 'idle' }, roster: false })).toBe('alive');
  });

  test('only a chosen end (stopped, completed, a clean exit) ends the watch; a crash or a login that ended waits', async () => {
    for (const kind of ['stopped', 'completed', 'clean_exit'])
      expect(await aliveOf({ record: { state: 'stopped', cause: { kind } }, roster: true })).toBe('ended');
    for (const kind of ['crashed', 'login_ended'])
      expect(await aliveOf({ record: { state: 'stopped', cause: { kind } }, roster: true })).toBe('waiting');
    expect(await aliveOf({ record: { state: 'stopped' }, roster: true })).toBe('waiting');
  });

  test('a read that fails is not known (nothing ends, nothing is told)', async () => {
    expect(await aliveOf({ record: { state: 'working' }, roster: 'throws' })).toBe('unknown');
  });
});

describe('the walls of the runtime of a lead: where a check the daemon spawns runs outside what its ferret may run', () => {
  const wallsOf = (options: {
    readonly record?: { runtime?: string } | undefined;
    readonly catalog?:
      | readonly { name: string; id: string; harness: string; fixedLayer?: { agentPermissions?: string } }[]
      | undefined;
    readonly drift?: Drift;
  }) =>
    leadWallsOf(
      {
        get: async () => options.record as never,
        launchDrift: async () => options.drift as never,
        harnessFacts: factsOf,
      },
      () => (options.catalog === undefined ? undefined : ({ catalog: async () => options.catalog } as never)),
    )(lead);
  /** What each harness says of itself: only Claude Code checks Auto itself; a harness nobody knows says nothing. */
  const factsOf = (key: string) =>
    key === 'claude-code' ? ({ checksAutoLaunch: true } as never) : key === 'codex' ? ({} as never) : undefined;
  const claude = (permissions: string) => [
    { name: 'rt', id: 'r-1', harness: 'claude-code', fixedLayer: { agentPermissions: permissions } },
  ];
  const codex = (permissions: string) => [
    { name: 'rt', id: 'r-2', harness: 'codex', fixedLayer: { agentPermissions: permissions } },
  ];

  test('Claude has none on any mode: its own judge sees the whole command', async () => {
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: claude('auto') })).toBe('open');
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: claude('skip'), drift: 'mode' })).toBe('open');
  });

  test('Codex on Auto has walls; on skip it has none only while it runs as launched', async () => {
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: codex('auto') })).toBe('walls');
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: codex('skip'), drift: 'current' })).toBe('open');
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: codex('skip'), drift: 'other' })).toBe('open');
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: codex('skip'), drift: 'mode' })).toBe('walls');
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: codex('skip'), drift: 'unknown' })).toBe('unknown');
  });

  test('what cannot be read is unknown, never open', async () => {
    expect(await wallsOf({ record: undefined, catalog: codex('skip') })).toBe('unknown');
    expect(await wallsOf({ record: {}, catalog: codex('skip') })).toBe('unknown');
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: undefined })).toBe('unknown');
    expect(await wallsOf({ record: { runtime: 'other' }, catalog: codex('skip') })).toBe('unknown');
  });

  test('a harness nobody knows is not known to be open', async () => {
    const third = [{ name: 'rt', id: 'r-3', harness: 'fake-third', fixedLayer: { agentPermissions: 'auto' } }];
    expect(await wallsOf({ record: { runtime: 'rt' }, catalog: third })).toBe('unknown');
  });
});

describe('what cannot be read is not known', () => {
  test('a ferret record that cannot be read leaves the walls unknown, never open', async () => {
    const walls = leadWallsOf(
      {
        get: async () => {
          throw new Error('the Ferrets plugin is not running');
        },
        harnessFacts: () => undefined,
      },
      () => ({ catalog: async () => [] }) as never,
    );
    expect(await walls(lead)).toBe('unknown');
  });
});

describe('who holds a task: the ferret, or one it started, however far down', () => {
  const parents: Record<string, string> = { c: 'b', b: 'a' };
  const parentOf = async (id: string) => parents[id];

  test('the holder itself, or a ferret below it, counts; another does not', async () => {
    expect(await lineageHolds(['a'], 'a', parentOf)).toBe(true);
    expect(await lineageHolds(['c'], 'a', parentOf)).toBe(true);
    expect(await lineageHolds([null, undefined, 'c'], 'b', parentOf)).toBe(true);
    expect(await lineageHolds(['a'], 'c', parentOf)).toBe(false);
    expect(await lineageHolds([null, undefined], 'a', parentOf)).toBe(false);
  });

  test('a chain longer than the bound is no lineage', async () => {
    const chain = async (id: string) => (id === 'top' ? undefined : String(Number(id) + 1));
    const start = String(0);
    expect(await lineageHolds([start], String(16), chain)).toBe(true);
    expect(await lineageHolds([start], String(17), chain)).toBe(false);
  });
});
