/**
 * THE ITEMS OF A FERRET THAT IS BEING STOPPED leave every list and number of this device at the press, and nothing is drawn again from memory: what is open
 * afterwards is what the machine says.
 */
import { describe, expect, it } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import { inboxBadgeOf } from '../../../app/lib/agenda-nav-badge.ts';
import { AGENDA_QUERY, ferretQuery } from '../../../app/lib/ask-find.ts';
import { AskStore } from '../../../app/lib/ask-store.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { PutAside, putAside } from '../../../app/lib/put-aside.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';

const D = daemonId('daemon-a');
const setUp = (pages: Parameters<typeof askWorld>[0]) => {
  const time = { at: 1_000 };
  const now = () => time.at;
  const world = askWorld(pages);
  const aside = new PutAside(now);
  const store = new AskStore(now, aside);
  // As a machine's runtime does it: rows go at once; once it is over the lists are read again.
  const reads: Promise<void>[] = [];
  aside.subscribe((daemon, back) => {
    if (back) reads.push(store.refresh(daemon, world.client()));
    else store.asideChanged(daemon);
  });
  const ids = (query = AGENDA_QUERY) => store.list(D, query).rows.map(each => each.id as string);
  return { time, world, aside, store, reads, ids };
};
const of = (n: number, ferret: string, over = {}) => row(n, { from: ferret, ...over });

describe('the items of a ferret that is being stopped', () => {
  it('go from every list at once, and only the ones the machine will close', async () => {
    const t = setUp({
      '': page([
        of(1, 'w1'),
        of(2, 'other'),
        of(3, 'other', { about: { kind: 'ferret', ref: 'w1' } }),
        of(4, 'w1', { type: 'input', request: 'own' }),
        of(5, 'w1', { type: 'topic' }),
        of(6, 'w1', { raisedBy: 'daemon', about: { kind: 'task', ref: 'F1' } }),
        of(7, 'w1', { type: 'agenda', raisedBy: 'daemon' }),
        of(8, 'w1', { state: 'answered' }),
      ]),
    });
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    await t.store.read(D, t.world.client(), ferretQuery('w1'));
    const asked = t.world.daemon.asked.length;
    t.aside.put(D, 'w1');
    for (const query of [AGENDA_QUERY, ferretQuery('w1')])
      expect(t.ids(query)).toEqual(['A2', 'A4', 'A5', 'A6', 'A7', 'A8']);
    expect(t.world.daemon.asked, 'nothing is asked of the machine for it').toHaveLength(asked);
    // Another machine's ferret of the same id is another ferret.
    t.aside.put(daemonId('daemon-b'), 'other');
    expect(t.ids()).toContain('A2');
  });

  it('stay away through every read until it is over, one raised in the last seconds and one on a later page too', async () => {
    const t = setUp({ '': page([of(1, 'w1'), of(2, 'other')], 'c2'), c2: page([of(3, 'w1'), of(4, 'other')]) });
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    t.aside.put(D, 'w1');
    await t.store.more(D, t.world.client(), AGENDA_QUERY);
    expect(t.ids()).toEqual(['A2', 'A4']);
    t.world.daemon.pages[''] = page([of(9, 'w1'), of(1, 'w1'), of(2, 'other')], 'c2');
    await t.store.refresh(D, t.world.client());
    expect(t.ids()).toEqual(['A2', 'A4']);
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    expect(t.ids()).toEqual(['A2', 'A4']);
  });

  it('are there again when nothing was closed, as the machine has them, not as they stood', async () => {
    const t = setUp({ '': page([of(1, 'w1'), of(2, 'w1'), of(3, 'other')]) });
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    const end = t.aside.put(D, 'w1');
    // Somebody answered one of the two on another device meanwhile.
    t.world.daemon.pages[''] = page([of(2, 'w1'), of(3, 'other')]);
    end(false);
    await Promise.all(t.reads);
    expect(t.ids()).toEqual(['A2', 'A3']);
    // It ends once.
    end(true);
    end(false);
    expect(t.reads).toHaveLength(1);
  });

  it('a read that left before they were closed does not bring them back, and a later one says what is open', async () => {
    const t = setUp({ '': page([of(1, 'w1'), of(3, 'other')]) });
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    const end = t.aside.put(D, 'w1');
    t.time.at = 2_000;
    // It leaves now, with the item still open, and lands after the closing, before the read that follows it.
    const line = t.world.client();
    const { conditional } = line;
    if (conditional === undefined) throw new Error('this client reads the list without its tag');
    const slow = Promise.withResolvers<void>();
    const served = Promise.withResolvers<void>();
    const held = {
      ...line,
      conditional: (async (...call: Parameters<typeof conditional>) => {
        const answer = await conditional(...call);
        served.resolve();
        await slow.promise;
        return answer;
      }) as typeof conditional,
    };
    const early = t.store.refresh(D, held);
    await served.promise;
    t.world.daemon.hang = true;
    t.time.at = 2_010;
    end(true);
    slow.resolve();
    await early;
    expect(t.ids()).toEqual(['A3']);
    t.world.daemon.hang = false;
    t.reads.length = 0;
    // Started again, the ferret raises a new one: it shows.
    t.time.at = 2_011;
    t.world.daemon.pages[''] = page([of(5, 'w1'), of(3, 'other')]);
    await t.store.refresh(D, t.world.client());
    expect(t.ids()).toEqual(['A5', 'A3']);
    // Two at once: the end of one is not the end of the other, and what is long over is forgotten.
    t.time.at = 200_000;
    const first = t.aside.put(D, 'w1');
    t.aside.put(D, 'w1');
    first(false);
    await Promise.all(t.reads);
    expect(t.ids()).toEqual(['A3']);
  });

  it('are not in the machine’s own count meanwhile: the rows are counted', async () => {
    const total = { total: { n: 2, exact: true } } as never;
    const t = setUp({ '': page([of(1, 'w1'), of(3, 'other')], null, total) });
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    expect(t.store.list(D, AGENDA_QUERY).total).toBe(2);
    const end = t.aside.put(D, 'w1');
    expect(t.store.list(D, AGENDA_QUERY).total).toBeUndefined();
    await t.store.refresh(D, t.world.client());
    expect(t.store.list(D, AGENDA_QUERY).total).toBeUndefined();
    end(false);
    await Promise.all(t.reads);
    expect(t.store.list(D, AGENDA_QUERY).total).toBe(2);
    // Closed: the read that follows in the same moment brings the machine's own count back.
    const closed = t.aside.put(D, 'w1');
    t.world.daemon.pages[''] = page([of(3, 'other')], null, { total: { n: 1, exact: true } } as never);
    closed(true);
    await Promise.all(t.reads);
    expect(t.store.list(D, AGENDA_QUERY).total).toBe(1);
  });

  it('the page this device held from before does not show them either', async () => {
    const t = setUp({ '': page([of(1, 'w1'), of(3, 'other')]) });
    await t.store.read(D, t.world.client(), AGENDA_QUERY);
    t.aside.put(D, 'w1');
    // A new page of the app: only the held copy is there, the machine does not answer.
    t.world.daemon.hang = true;
    const again = new AskStore(() => t.time.at, t.aside);
    void again.read(D, t.world.client(), AGENDA_QUERY);
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(again.list(D, AGENDA_QUERY)).toMatchObject({ held: true });
    expect(again.list(D, AGENDA_QUERY).rows.map(each => each.id as string)).toEqual(['A3']);
  });

  it('the number on the Agenda’s door falls with them, and stands again when they stay open', async () => {
    const immediate = {
      now: () => Date.now(),
      schedule: (run: () => void) => {
        setTimeout(run, 0);
        return () => undefined;
      },
    };
    const settle = async () => {
      for (let turn = 0; turn < 12; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
    };
    const world = askWorld();
    world.daemon.pagesFor = query =>
      query.requests === 'only'
        ? page([])
        : page([of(1, 'w1'), of(2, 'w1'), of(3, 'other')], null, { total: { n: 3, exact: true } } as never);
    const client = world.client();
    noteClientDaemon(client, 'daemon-a');
    const badge = inboxBadgeOf(client as never, immediate);
    const stop = badge.subscribe(() => undefined);
    await settle();
    expect(badge.count()).toBe(3);
    const elsewhere = putAside.put(daemonId('daemon-b'), 'other');
    expect(badge.count()).toBe(3);
    const end = putAside.put(D, 'w1');
    expect(badge.count()).toBe(1);
    end(false);
    elsewhere(false);
    await settle();
    expect(badge.count()).toBe(3);
    stop();
  });
});
