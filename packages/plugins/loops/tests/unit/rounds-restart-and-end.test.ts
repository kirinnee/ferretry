/**
 * THE RESTART WAIT AND THE END OF A LOOP, TOGETHER. `standing()` waits for a member whose terminal vanished in a computer restart and may
 * stop it (`restart-wait.ts`); the look at the end stops an ended run's family by who started a ferret last (`run-family.ts`). Both real
 * adapters here read ONE made-up Ferrets, with the cause lines it would write, so neither rule can undo the other. Invented names only.
 */
import { describe, expect, test } from 'bun:test';
import { familyAdapter, ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { CONFIG, rig } from '../support/rounds-rig.ts';

type Actor = { readonly kind: 'owner' | 'daemon' | 'plugin' | 'ferret'; readonly id?: string };
interface Ferret {
  live: boolean;
  /** Why it ended, as Ferrets says it. */
  end?: string;
  stateAt: number;
  readonly parent?: string;
  readonly causes: { readonly act: 'start' | 'stop' | 'revive'; readonly actor: Actor; readonly at: string }[];
}

/** A run at work: a builder with one helper, over one Ferrets; `restart` is the computer going down and Ferretry coming up again. */
async function atWork() {
  const all = new Map<string, Ferret>();
  const stops: string[] = [];
  const iso = (ms: number): string => new Date(ms).toISOString();
  const now = (): number => r.fakes.now;
  const begin = (id: string, actor: Actor, at: number, parent?: string): void =>
    void all.set(id, {
      live: true,
      stateAt: at,
      ...(parent === undefined ? {} : { parent }),
      causes: [{ act: 'start', actor, at: iso(at) }],
    });
  const api = {
    get: async (id: string) => {
      const found = all.get(id);
      if (found === undefined) return undefined;
      return {
        id,
        name: id,
        state: found.live ? 'working' : 'stopped',
        stateAt: iso(found.stateAt),
        ...(found.live ? {} : { cause: { kind: found.end } }),
      };
    },
    rosterComplete: async () => true,
    list: async () =>
      [...all].filter(([, each]) => each.live).map(([id]) => ({ id, name: id, folder: '/work/lead', birth: 'agent' })),
    mayTouch: (root: string, ferret: string) => {
      for (let at: string | undefined = ferret; at !== undefined; at = all.get(at)?.parent)
        if (at === root) return true;
      return false;
    },
    causes: async (id: string) => ({ kind: 'read', causes: all.get(id)?.causes.slice(-5) ?? [] }),
    handle: async () => '%1',
    lastAutoResume: async () => null,
    stop: async (id: string, _how: string, reason: string, only?: { readonly confirm: () => Promise<boolean> }) => {
      if (only !== undefined && !(await only.confirm())) return;
      const found = all.get(id)!;
      stops.push(`${id}: ${reason}`);
      Object.assign(found, { live: false, end: 'stopped' });
      found.causes.push({ act: 'stop', actor: { kind: 'plugin', id: 'loops' }, at: iso(now()) });
    },
  };
  const boot = () =>
    ferretsAdapter(api as never, { nowMs: now, isMember: async ferret => await r.rounds.isActiveMember(ferret) });
  const r = await rig(CONFIG, fakes => {
    begin('fy-lead', { kind: 'owner' }, fakes.now);
    fakes.family = familyAdapter(api as never);
  });
  const start = r.fakes.ferrets.start;
  const daemonUp = () => {
    r.fakes.ferrets = {
      ...boot(),
      start: async request => {
        const started = await start(request);
        if (started.ok && !all.has(started.value.ferret))
          begin(started.value.ferret, { kind: 'plugin', id: 'loop' }, now(), request.lead);
        return started;
      },
    };
    return r.build();
  };
  let daemon = daemonUp();
  const looks = async (n: number): Promise<void> => {
    for (let index = 0; index < n; index += 1) {
      r.fakes.advance(15_000);
      await r.ticks(1, daemon);
    }
  };
  await looks(2);
  const builder = r.fakes.ferretOf(1, 'builder');
  begin('oak', { kind: 'ferret', id: builder }, now(), builder);
  return {
    r,
    builder,
    stops,
    looks,
    up: (id: string) => all.get(id)?.live,
    end: async () => await daemon.stopRun((await r.run()) as never, 'enough'),
    restart: (...down: string[]): void => {
      for (const id of down) Object.assign(all.get(id)!, { live: false, end: 'terminal_gone', stateAt: now() });
      daemon = daemonUp();
    },
    revive: (id: string, actor: Actor): void => {
      Object.assign(all.get(id)!, { live: true, stateAt: now() });
      all.get(id)!.causes.push({ act: 'revive', actor, at: iso(now()) });
    },
  };
}
const DAEMON: Actor = { kind: 'daemon' };
const LEAD: Actor = { kind: 'ferret', id: 'fy-lead' };

describe('a computer restart around the end of a loop', () => {
  test('the loop ends while its builder is waited for: once Ferretry brings the two back, both go', async () => {
    const w = await atWork();
    w.restart(w.builder, 'oak');
    await w.looks(4);
    expect(w.r.fakes.started).toHaveLength(1); // waited for: no second builder
    await w.end();
    expect(w.stops).toEqual([]);
    // Twice: the look's own stop is the newest line the second time, and it is nobody's wish to go on.
    for (let recovery = 0; recovery < 2; recovery += 1) {
      w.r.fakes.advance(120_000);
      w.revive(w.builder, DAEMON);
      w.revive('oak', DAEMON);
      await w.looks(1);
      expect([w.up(w.builder), w.up('oak')]).toEqual([false, false]);
    }
  });

  test('a builder the wait gave up on and stopped: after the end a late recovery of it goes too', async () => {
    const w = await atWork();
    w.restart(w.builder);
    await w.looks(45);
    expect(w.stops).toEqual([`${w.builder}: it did not come back after its terminal ended`]);
    expect((await w.r.round(1))?.missed).toBe(true);
    await w.end();
    w.r.fakes.advance(120_000);
    w.revive(w.builder, DAEMON);
    await w.looks(1);
    expect(w.up(w.builder)).toBe(false);
  });

  test('the lead resumed the builder after the end: a restart and the recovery change nothing, both rules leave it alone', async () => {
    const w = await atWork();
    await w.end();
    expect(w.up(w.builder)).toBe(false);
    w.r.fakes.advance(60_000);
    w.revive(w.builder, LEAD);
    await w.looks(4);
    const before = w.stops.length;
    w.restart(w.builder);
    await w.looks(4);
    w.revive(w.builder, DAEMON);
    await w.looks(45);
    expect(w.up(w.builder)).toBe(true);
    expect(w.stops).toHaveLength(before);
  });
});
