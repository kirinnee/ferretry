/**
 * THE DAEMON HALF'S OWN HOOKS (G1): `ferret.changed` (a started ferret adopts the machine default; a ferret that went idle
 * with asks waiting buzzes ONCE for the stop) and the answered wake-up whose seen mark cannot be written. The hooks are
 * taken from the built half and called as the host would; the buzz is what Access is handed.
 */
import { describe, expect, test } from 'bun:test';
import { AskAnsweredV2, AskArchivedV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, sampleRaise } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { AccessBuzzApi } from '../../../contract/others.ts';
import agenda from '../../../daemon/index.ts';
import { gateLikeAdmission } from '../../support/gate.ts';
import { raiseAsk } from './support.ts';

const ANSWER_ID = `an_${'0'.repeat(24)}`;

async function world() {
  const store = new StubAsksV2Store();
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), name: 'builder' });
  const buzzed: Array<Parameters<AccessBuzzApi['buzz']>[0]> = [];
  const access: AccessBuzzApi = {
    buzz: async message => {
      buzzed.push(message);
      return 1;
    },
    clear: async () => 1,
  };
  const moved: string[] = [];
  const built: { half?: ReturnType<NonNullable<typeof agenda.build>> } = {};
  const implementation = {
    ...agenda,
    build: (ctx: Parameters<NonNullable<typeof agenda.build>>[0]) => {
      built.half = agenda.build?.(ctx);
      return built.half as NonNullable<typeof built.half>;
    },
  } as typeof agenda;
  const host = await testHost({
    plugins: [implementation],
    gate: gateLikeAdmission(),
    fakes: {
      asks: Object.assign(store.view('agenda'), { ferretMoved: async (ferret: string) => void moved.push(ferret) }),
      ferrets,
    },
    uses: { access },
  });
  const changed = async (payload: { ferret: string; state: string; previous?: string; change: string }) => {
    built.half?.hooks?.['ferret.changed']?.(payload as never);
    // The hook starts its work and does not wait for it: give the turns it needs to finish.
    for (let i = 0; i < 20; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
    await host.settle();
  };
  const modes = () => host.state('agenda').files.get('modes.json');
  const warnings = () => host.logs.filter(entry => entry.level === 'warn').map(entry => entry.message);
  return { host, store, ferrets, buzzed, changed, modes, moved, warnings };
}

describe('ferret.changed', () => {
  test('a ferret that went idle with an ask waiting on the owner buzzes once, named by what is waiting', async () => {
    const { store, buzzed, changed } = await world();
    await raiseAsk(store, 'f1', 'e1', { kind: 'yesno', title: 'Ship it?' });
    await changed({ ferret: 'f1', state: 'idle', previous: 'busy', change: 'state' });
    expect(buzzed).toHaveLength(1);
    expect(buzzed[0]?.title).toBe('builder is stopped · 1 needs you');
    expect(buzzed[0]?.body).toContain('Ship it?');
    expect(buzzed[0]?.tag).toContain('f1');
  });

  test('Asks hears of a ferret that stops, starts or goes away, and of no other change', async () => {
    const { changed, moved } = await world();
    await changed({ ferret: 'f1', state: 'working', previous: 'idle', change: 'state' });
    await changed({ ferret: 'f1', state: 'idle', previous: 'idle', change: 'renamed' });
    expect(moved).toEqual([]);
    await changed({ ferret: 'f1', state: 'stopped', previous: 'idle', change: 'stopped' });
    await changed({ ferret: 'f1', state: 'starting', previous: 'stopped', change: 'state' });
    await changed({ ferret: 'f2', state: 'stopped', change: 'archived' });
    expect(moved).toEqual(['f1', 'f1', 'f2']);
  });

  test('a turn that was announced only when it was over (began and ended at once) rings once for the item it left', async () => {
    const { store, buzzed, changed } = await world();
    await raiseAsk(store, 'f1', 'e1', { kind: 'yesno', title: 'Ship it?' });
    await changed({ ferret: 'f1', state: 'working', previous: 'idle', change: 'state' });
    await changed({ ferret: 'f1', state: 'idle', previous: 'working', change: 'state' });
    await changed({ ferret: 'f1', state: 'idle', previous: 'idle', change: 'state' });
    expect(buzzed.map(each => each.title)).toEqual(['builder is stopped · 1 needs you']);
  });

  test('says how many are waiting, and a ferret Ferrets no longer lists is named by its id', async () => {
    const { store, buzzed, changed } = await world();
    await raiseAsk(store, 'ghost', 'g1', { kind: 'yesno', title: 'First' });
    await raiseAsk(store, 'ghost', 'g2', { kind: 'yesno', title: 'Second' });
    await changed({ ferret: 'ghost', state: 'idle', previous: 'busy', change: 'state' });
    expect(buzzed).toHaveLength(1);
    expect(buzzed[0]?.title).toBe('ghost is stopped · 2 need you');
  });

  test('buzzes nothing when no ask waits on the owner', async () => {
    const { buzzed, changed } = await world();
    await changed({ ferret: 'f1', state: 'idle', previous: 'busy', change: 'state' });
    expect(buzzed).toEqual([]);
  });

  test('buzzes nothing for a ferret that was already idle, or that is busy, or for a change that is not its state', async () => {
    const { store, buzzed, changed } = await world();
    await raiseAsk(store, 'f1', 'e1', { kind: 'yesno', title: 'Ship it?' });
    await changed({ ferret: 'f1', state: 'idle', previous: 'idle', change: 'state' });
    await changed({ ferret: 'f1', state: 'busy', previous: 'idle', change: 'state' });
    await changed({ ferret: 'f1', state: 'idle', previous: 'idle', change: 'renamed' });
    expect(buzzed).toEqual([]);
  });

  test('a ferret that has just started follows the machine default: its mode is recorded on, once', async () => {
    const { changed, modes } = await world();
    expect(modes()).toBeUndefined();
    await changed({ ferret: 'f1', state: 'busy', change: 'started' });
    expect(modes()).toContain('f1');
    const recorded = modes();
    await changed({ ferret: 'f1', state: 'busy', change: 'started' });
    expect(modes()).toBe(recorded);
  });

  test('a follow that fails is a warning in words, never a throw', async () => {
    const { host, changed, warnings } = await world();
    host.state('agenda').files.set('modes.json', '{ not json');
    await changed({ ferret: 'f1', state: 'busy', change: 'started' });
    expect(warnings().some(message => message.startsWith('agenda could not follow a ferret change:'))).toBe(true);
  });
});

describe('asks.v2.answered', () => {
  test('an answer to what the program asked about a ferret is seen on that ferret’s board; about the machine, on none', async () => {
    const { host, store } = await world();
    const board = store.view('board');
    const refs = [
      await board.raise(sampleRaise(1, { about: { kind: 'ferret', ref: 'f1' } }), { requestId: 'raise:1' as never }),
      await board.raise(sampleRaise(2), { requestId: 'raise:2' as never }),
    ];
    for (const ref of refs) host.emit(AskAnsweredV2, { ask: ref, answerId: ANSWER_ID as never, raiser: 'board' });
    await host.settle();
    const { seen } = JSON.parse(host.state('agenda').files.get('seen.json') ?? '{}') as {
      seen: Record<string, object>;
    };
    expect(Object.entries(seen).map(([ferret, asks]) => [ferret, Object.keys(asks)])).toEqual([['f1', ['A1']]]);
  });

  test('a seen mark that cannot be written is a warning in words, and the wake-up is not lost to a throw', async () => {
    const { host, store, warnings } = await world();
    const ref = await raiseAsk(store, 'f1', 'e1');
    host.state('agenda').files.set('seen.json', '{ not json');
    host.emit(AskAnsweredV2, { ask: ref, answerId: ANSWER_ID as never, raiser: 'agenda' });
    await host.settle();
    expect(warnings().some(message => message.startsWith('seen mark failed:'))).toBe(true);
  });
});

describe('what an archive makes the agenda forget (R1)', () => {
  test('an archived ask loses its seen mark; an archived ferret loses its recorded mode', async () => {
    const { host, store, changed, modes } = await world();
    const ref = await raiseAsk(store, 'f1', 'e1');
    host.emit(AskAnsweredV2, { ask: ref, answerId: ANSWER_ID as never, raiser: 'agenda' });
    await host.settle();
    expect(host.state('agenda').files.get('seen.json')).toContain(ref);
    await changed({ ferret: 'f1', state: 'busy', change: 'started' });
    expect(modes()).toContain('f1');

    host.emit(AskArchivedV2, { ask: ref, ferret: 'f1' });
    await host.settle();
    expect(host.state('agenda').files.get('seen.json')).not.toContain(ref);
    expect(modes()).toContain('f1');

    await changed({ ferret: 'f1', state: 'idle', previous: 'idle', change: 'archived' });
    expect(modes()).not.toContain('f1');
  });

  test('a machine ask (no ferret) that was archived loses its seen mark too, and a ferret ask beside it keeps its own', async () => {
    const { host, store, warnings } = await world();
    const ref = await raiseAsk(store, 'f1', 'e1');
    host.emit(AskAnsweredV2, { ask: ref, answerId: ANSWER_ID as never, raiser: 'agenda' });
    await host.settle();
    const files = host.state('agenda').files;
    const held = JSON.parse(files.get('seen.json') ?? '{}') as { seen: Record<string, Record<string, string>> };
    const at = Object.values(held.seen.f1 ?? {})[0] ?? '2026-12-01T00:00:00.000Z';
    held.seen['machine-agenda'] = { A901: at };
    files.set('seen.json', JSON.stringify(held));

    host.emit(AskArchivedV2, { ask: 'A901' as never });
    await host.settle();

    const after = JSON.parse(files.get('seen.json') ?? '{}') as { seen: Record<string, Record<string, string>> };
    expect(Object.keys(after.seen)).toEqual(['f1']);
    expect(Object.keys(after.seen.f1 ?? {})).toEqual([ref]);
    expect(warnings()).toEqual([]);
  });

  test('an archive of a ferret or an ask the agenda never recorded is a warning-free no-op', async () => {
    const { host, store, changed, warnings } = await world();
    const ref = await raiseAsk(store, 'f1', 'e1');
    host.emit(AskArchivedV2, { ask: ref, ferret: 'f1' });
    host.emit(AskArchivedV2, { ask: ref });
    await changed({ ferret: 'f1', state: 'idle', previous: 'idle', change: 'removed' });
    await host.settle();
    expect(warnings()).toEqual([]);
    expect(host.state('agenda').files.get('seen.json')).toBeUndefined();
  });
});
