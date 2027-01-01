/** Whose hand a terminal is in when a start is typed there (docs/pack-mode.md): looked up at that moment, from its own name. */
import { describe, expect, it } from 'bun:test';
import { terminalNameOf } from '@ferretry/core-ferrets/contract';
import { type JobStartedBy, SURFACE_EVENT_TYPES, type SurfaceControlView } from '../../../../contract/index.ts';
import { ManagedTerminalService } from '../../../../daemon/adapters/terminal/service.ts';
import type { TerminalRecord, TerminalRuntimePort } from '../../../../daemon/lib/terminal/contracts.ts';
import { handOfTerminal, type KnownTerminal } from '../../../../daemon/lib/terminal/hand.ts';

const OWNER = 'wren-1';
const ID = '0123456789ab';
const AT = '2026-11-01T11:00:00.000Z';
const surface = { surface: 'terminal', id: ID } as const;
const taken = { ...surface, by: { by: 'local' }, since: AT };
const given = { ...surface, by: { by: 'local' }, at: AT };
const BY_FERRET: KnownTerminal = { live: true, openedBy: { by: 'agent', sessionId: 'kai-1' } };
const BY_PERSON: KnownTerminal = { live: true, openedBy: { by: 'local' } };

const hand = async (
  terminal: KnownTerminal | undefined,
  over: {
    readonly takeovers?: readonly unknown[];
    readonly handed?: readonly unknown[];
    readonly history?: readonly { readonly type: string; readonly data: unknown }[];
    readonly name?: string;
    /** The name is a job's, started by this one; `gone` is one that is not kept. */
    readonly job?: JobStartedBy | 'gone';
  } = {},
) =>
  await handOfTerminal(
    {
      terminal: async (owner, id) => (owner === OWNER && id === ID ? terminal : undefined),
      job: async (owner, id) => (owner === OWNER && id === ID && over.job !== 'gone' ? over.job : undefined),
      view: async () => ({ takeovers: over.takeovers ?? [], handed: over.handed ?? [] }) as never as SurfaceControlView,
      history: async () => over.history ?? [],
    },
    over.name ?? terminalNameOf({ daemon: 'fy_daemon_a', owner: OWNER, id: ID, job: over.job !== undefined }),
  );

describe('a terminal that runs', () => {
  it('should be its ferret’s when a ferret opened it, and a person’s when they did', async () => {
    expect(await hand(BY_FERRET)).toEqual({ by: 'ferret', ferret: 'kai-1' });
    expect(await hand(BY_PERSON)).toEqual({ by: 'person' });
    // One nobody is recorded as the opener of is not taken for a ferret's.
    expect(await hand({ live: true })).toEqual({ by: 'person' });
  });

  it('should be the ferret’s once the person handed it over', async () => {
    expect(await hand(BY_PERSON, { handed: [given] })).toEqual({ by: 'ferret', ferret: OWNER });
    expect(await hand(BY_PERSON, { handed: [{ ...given, id: 'another' }] })).toEqual({ by: 'person' });
  });

  it('should be the person’s while they hold it, whoever opened it', async () => {
    expect(await hand(BY_FERRET, { takeovers: [taken] })).toEqual({ by: 'person' });
    expect(await hand(BY_PERSON, { handed: [given], takeovers: [taken] })).toEqual({ by: 'person' });
  });
});

describe('a job', () => {
  it('should be whoever started it, whatever a terminal of the same id says, and nobody’s once it is not kept', async () => {
    expect(await hand(BY_PERSON, { job: { by: 'agent', sessionId: 'kai-1' } })).toEqual({
      by: 'ferret',
      ferret: 'kai-1',
    });
    expect(await hand(BY_FERRET, { job: { by: 'person' } })).toEqual({ by: 'person' });
    expect(await hand(BY_PERSON, { job: 'gone' })).toBeUndefined();
  });
});

describe('a terminal that is gone', () => {
  const opened = { type: SURFACE_EVENT_TYPES.opened, data: { ...surface, agentSessionId: 'kai-1', at: AT } };
  const takeover = { type: SURFACE_EVENT_TYPES.takeover, data: taken };
  const handback = { type: SURFACE_EVENT_TYPES.handback, data: { ...surface, at: AT } };
  const handed = { type: SURFACE_EVENT_TYPES.handed, data: given };

  it('should be in its last known hand, the person’s too', async () => {
    expect(await hand({ ...BY_FERRET, live: false })).toEqual({ by: 'ferret', ferret: 'kai-1' });
    expect(await hand({ ...BY_PERSON, live: false })).toEqual({ by: 'person' });
    expect(await hand({ ...BY_PERSON, live: false }, { history: [handed] })).toEqual({ by: 'ferret', ferret: OWNER });
  });

  it('should be read from what was written down when this daemon never saw it', async () => {
    expect(await hand(undefined, { history: [opened] })).toEqual({ by: 'ferret', ferret: 'kai-1' });
    expect(await hand(undefined, { history: [opened, takeover] })).toEqual({ by: 'person' });
    expect(await hand(undefined, { history: [opened, takeover, handback] })).toEqual({ by: 'ferret', ferret: 'kai-1' });
  });

  it('should be nobody’s that is known when nothing says so, and a name of another shape is none of ours', async () => {
    expect(await hand(undefined)).toBeUndefined();
    const other = { ...opened, data: { ...opened.data, id: 'another' } };
    expect(await hand(undefined, { history: [other] })).toBeUndefined();
    for (const name of ['', 'wren-1', '/0123', 'a/b', 'a/b/c/d', 'a/b/job/', '../x/y/z', 'a b/c'])
      expect(await hand(BY_FERRET, { name })).toBeUndefined();
  });
});

describe('what the terminals remember of one that ended', () => {
  const record: TerminalRecord = {
    id: ID,
    ownerId: OWNER,
    title: 'shed',
    root: '/work',
    tmuxSession: 'fy-webterm-x',
    createdAtMs: 1,
    lastActivityAtMs: 1,
    cols: 80,
    rows: 24,
    openedBy: { by: 'agent', sessionId: 'kai-1' },
  };

  it('should say who opened it after its shell exited, and nothing of one it never saw', async () => {
    let listed: readonly TerminalRecord[] = [record];
    const service = new ManagedTerminalService(
      { list: async () => listed } as unknown as TerminalRuntimePort,
      { resolve: async () => undefined },
      { now: () => 0 },
      { next: () => 'id' },
    );
    expect(await service.known(OWNER, ID)).toEqual(BY_FERRET);
    listed = [];
    expect(await service.known(OWNER, ID)).toEqual({ ...BY_FERRET, live: false });
    expect(await service.known(OWNER, 'another')).toBeUndefined();
  });
});
