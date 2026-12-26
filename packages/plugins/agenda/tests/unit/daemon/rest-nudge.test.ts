import { describe, expect, test } from 'bun:test';
import type { AskRow } from '@ferretry/core-asks/contract/v2';
import {
  AGENDA_REST_NUDGE_ID_PREFIX,
  AGENDA_REST_NUDGE_LIMIT,
  AGENDA_REST_NUDGE_MAX_MS,
  AGENDA_REST_NUDGE_MS,
  AgendaRestNudger,
  PRUNE_SUBJECT,
  pruneRecords,
  restNudgeCount,
  restNudgeDueAt,
  restNudgeMessage,
  restNudgeSendId,
  restNudgesDue,
  type AgendaRestNudgePorts,
  type RestItem,
  type RestNudgeRecord,
} from '../../../daemon/lib/rest-nudge.ts';
import { AGENDA_NUDGE_MARK, NudgeSendFailure } from '../../../daemon/lib/turn-nudge.ts';

const REPLIED = '2026-11-03T09:00:00.000Z';
const at = (minutes: number): string => new Date(Date.parse(REPLIED) + minutes * 60_000).toISOString();
const FERRET = 'ms8kkfyd-95b7037e';

/** An open ask the owner replied to: it rests, `waiting: 'ferret'`, since `at` (REPLIED). A v2 row has no resting sub-state. */
const resting = (id: string, over: Partial<AskRow> = {}): AskRow =>
  ({
    id,
    ref: `^${id}`,
    type: 'task',
    state: 'open',
    title: `Ask ${id}`,
    urgency: 1,
    waiting: 'ferret',
    about: { kind: 'ferret', ref: FERRET },
    from: FERRET,
    raisedBy: 'agent',
    at: REPLIED,
    ...over,
  }) as unknown as AskRow;

/** The open asks one ferret holds, as the sweep's one read returns them. */
const board = (...items: RestItem[]): AskRow[] => items.map(item => ({ ...item, from: FERRET }) as unknown as AskRow);

const record = (over: Partial<RestNudgeRecord> = {}): RestNudgeRecord => ({
  since: REPLIED,
  nudges: 1,
  at: at(30),
  sendId: 's1',
  ...over,
});

/** What this daemon recorded when it first saw the item resting: the rest's clock (G: a v2 row has none of its own). */
const seen = (over: Partial<RestNudgeRecord> = {}): RestNudgeRecord =>
  record({ nudges: 0, at: REPLIED, sendId: 'seen', ...over });
const seenAll = (items: readonly RestItem[]): Record<string, RestNudgeRecord> =>
  Object.fromEntries(items.map(item => [item.id, seen({ since: item.at })]));

describe('an item object that sleeps after its answer', () => {
  test('is never reminded of: it holds what came of the answer, and nothing is owed', () => {
    const sleeping = resting('A1', { type: 'agenda' });
    expect(restNudgesDue([sleeping], { A1: seen() }, Date.parse(at(600)))).toEqual([]);
  });
});

describe('when a resting item’s nudge is due', () => {
  test('is 30 minutes after it began resting, then doubles after each nudge, up to a day', () => {
    expect(AGENDA_REST_NUDGE_MS).toBe(30 * 60_000);
    expect(restNudgeDueAt(resting('A1'), { A1: seen() })).toBe(Date.parse(at(30)));
    expect(restNudgeDueAt(resting('A1'), {})).toBeUndefined();
    expect(restNudgeDueAt(resting('A1'), { A1: record({ nudges: 1, at: at(30) }) })).toBe(Date.parse(at(90)));
    expect(restNudgeDueAt(resting('A1'), { A1: record({ nudges: 2, at: at(90) }) })).toBe(Date.parse(at(210)));
    expect(restNudgeDueAt(resting('A1'), { A1: record({ nudges: 6, at: at(0) }) })).toBe(
      Date.parse(at(0)) + AGENDA_REST_NUDGE_MAX_MS,
    );
  });

  test('is never for an item waiting on the owner, or a snoozed one', () => {
    // v2 dropped `working` (a ferret taking the item on) and the done state: a closed ask is not in the open read at all.
    expect(restNudgeDueAt(resting('A1', { waiting: 'owner' }), {})).toBeUndefined();
    expect(restNudgeDueAt(resting('A1', { waiting: 'snoozed', snoozedUntil: at(600) }), {})).toBeUndefined();
  });

  test('is never once the rest has had its cap of nudges', () => {
    // v2 dropped the board's own carried count (`resting.nudges`): this daemon's record is the only counter.
    expect(restNudgeDueAt(resting('A1'), { A1: record({ nudges: AGENDA_REST_NUDGE_LIMIT - 1 }) })).toBeDefined();
    expect(restNudgeDueAt(resting('A1'), { A1: record({ nudges: AGENDA_REST_NUDGE_LIMIT }) })).toBeUndefined();
  });

  test('counts only the rest it is in: no record, or an item not resting, is zero', () => {
    expect(restNudgeCount(resting('A1'), { A1: record({ nudges: 3 }) })).toBe(3);
    expect(restNudgeCount(resting('A1'), {})).toBe(0);
    expect(restNudgeCount(resting('A1', { waiting: 'owner' }), { A1: record({ nudges: 3 }) })).toBe(0);
  });

  test('reads the record’s own last nudge, and says nothing when no clock reads', () => {
    expect(restNudgeDueAt(resting('A1'), { A1: seen({ since: 'not a time' }) })).toBeUndefined();
  });
});

describe('which items are due', () => {
  test('only the ferret’s own raises (never the daemon’s, a notice’s), due by now, oldest first', () => {
    const daemonOther = resting('A3', { raisedBy: 'daemon', about: { kind: 'machine' } });
    const gateFollowup = resting('A6', { raisedBy: 'daemon', about: { kind: 'task', ref: 'F12' }, at: at(5) });
    const cardAgenda = resting('A7', { raisedBy: 'daemon', about: { kind: 'task', ref: 'F12' }, at: at(7) });
    const notice = resting('A5', { type: 'notice' });
    // A topic a ferret made is a record nobody replies on: never nudged for a reply that cannot exist.
    const topic = resting('A8', { type: 'topic' });
    const items = [
      topic,
      resting('A2', { at: at(10) }),
      resting('A1'),
      daemonOther,
      notice,
      gateFollowup,
      cardAgenda,
      resting('A4', { at: at(25) }),
    ];

    const due = restNudgesDue(items, seenAll(items), Date.parse(at(45)));

    expect(due.map(item => item.id as string)).toEqual(['A1', 'A2']);
  });
});

describe('the words and the send id', () => {
  test('one short message names every item and says how to answer, rest or close', () => {
    const message = restNudgeMessage([resting('A1'), resting('A2')], 'fy');
    expect(message.startsWith(AGENDA_NUDGE_MARK)).toBe(true);
    expect(message).toContain('^A1 «Ask A1», ^A2 «Ask A2»');
    expect(message).toContain('Rewrite each and answer in it:');
    expect(message).toContain('fy agenda put A1 --file f');
    expect(message).not.toContain('agenda rest');
    expect(message).toContain('fy agenda done A1');
    expect(restNudgeMessage([resting('A1')], 'fy')).toContain('Rewrite it and answer in it:');
    expect(restNudgeMessage([], 'fy')).toContain('fy agenda put A1');
  });

  test('the send id names the ferret, the first item, the rest it is in and which nudge it is', () => {
    const first = restNudgeSendId(FERRET, resting('A1'), { A1: seen() });
    expect(first).toBe(`${AGENDA_REST_NUDGE_ID_PREFIX}${FERRET}-A1.${Date.parse(REPLIED)}.1`);
    expect(restNudgeSendId(FERRET, resting('A1'), { A1: record({ nudges: 1 }) })).toBe(
      `${AGENDA_REST_NUDGE_ID_PREFIX}${FERRET}-A1.${Date.parse(REPLIED)}.2`,
    );
    const later = resting('A1', { at: at(100) });
    expect(restNudgeSendId(FERRET, later, { A1: seen({ since: at(100) }) })).not.toBe(first);
    expect(restNudgeSendId(FERRET, resting('A1', { waiting: 'owner' }), {})).toContain('NaN');
  });
});

/** The store the way the state adapter behaves, and a world to sweep. */
const world = (over: { enabled?: boolean; running?: boolean; failSend?: string | Error; rows?: AskRow[] } = {}) => {
  const clock = { value: REPLIED };
  const files = new Map<string, Record<string, RestNudgeRecord>>();
  const sent: Array<{ ferret: string; sendId: string; message: string }> = [];
  const failures: unknown[] = [];
  const reserved: string[][] = [];
  const pruneWrites: string[][] = [];
  const state = {
    failSend: over.failSend,
    enabled: over.enabled ?? true,
    running: over.running ?? true,
    roster: undefined as readonly string[] | undefined,
    rosterFails: false,
    truncated: false,
  };
  const rows = over.rows ?? board(resting('A1'), resting('A2'));
  // The daemon saw every resting row at REPLIED (the clock's first reading).
  for (const row of rows)
    if (row.from !== undefined && row.waiting === 'ferret')
      files.set(row.from, { ...(files.get(row.from) ?? {}), [row.id]: seen() });
  const ports: AgendaRestNudgePorts = {
    records: async ferret => files.get(ferret) ?? {},
    reserve: async (ferret, taken, live) => {
      reserved.push(Object.keys(taken));
      const next = {
        ...Object.fromEntries(Object.entries(files.get(ferret) ?? {}).filter(([id]) => live.includes(id))),
        ...taken,
      };
      // The way the state adapter behaves: a ferret left with no records is removed.
      if (Object.keys(next).length === 0) files.delete(ferret);
      else files.set(ferret, next);
    },
    release: async (ferret, sendId, prior) => {
      const next = { ...(files.get(ferret) ?? {}) };
      for (const [id, before] of Object.entries(prior)) {
        if (next[id]?.sendId !== sendId) continue;
        if (before === undefined) delete next[id];
        else next[id] = before;
      }
      files.set(ferret, next);
    },
    // The way the state adapter behaves: a write only when something is dropped.
    prune: async (roster, resting) => {
      const held = Object.fromEntries(files);
      const dropped = pruneRecords(held, roster, resting);
      if (dropped === held) return;
      pruneWrites.push(Object.keys(dropped));
      files.clear();
      for (const [ferret, records] of Object.entries(dropped)) files.set(ferret, { ...records });
    },
    roster: async () => {
      if (state.rosterFails) throw new Error('the roster is unreadable');
      return state.roster ?? [...new Set(rows.flatMap(row => (row.from === undefined ? [] : [row.from])))];
    },
    enabled: () => state.enabled,
    rows: async () => ({ rows, truncated: state.truncated }),
    running: async () => state.running,
    now: () => clock.value,
    send: async (ferret, sendId, message) => {
      if (state.failSend !== undefined)
        throw typeof state.failSend === 'string' ? new NudgeSendFailure(state.failSend, 'refused') : state.failSend;
      sent.push({ ferret, sendId, message });
    },
    failed: (_ferret, error) => void failures.push(error),
  };
  const nudger = () => new AgendaRestNudger(ports, 'fy');
  return { clock, files, sent, failures, reserved, pruneWrites, state, nudger, ports, rows };
};

describe('the silence nudge sweep', () => {
  test('nudges the ferret once for both items after 30 minutes, and not again until the backoff', async () => {
    const { clock, nudger, sent, files } = world();
    const sweeper = nudger();

    clock.value = at(29);
    const early = await sweeper.sweep();
    clock.value = at(31);
    const due = await sweeper.sweep();
    clock.value = at(60);
    const tooSoon = await sweeper.sweep();
    clock.value = at(92);
    const backoff = await sweeper.sweep();

    expect([early, due, tooSoon, backoff]).toEqual([0, 1, 0, 1]);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.sendId).toBe(`${AGENDA_REST_NUDGE_ID_PREFIX}${FERRET}-A1.${Date.parse(REPLIED)}.1`);
    expect(sent[1]?.sendId).toBe(`${AGENDA_REST_NUDGE_ID_PREFIX}${FERRET}-A1.${Date.parse(REPLIED)}.2`);
    expect(sent[0]?.message).toContain('^A1 «Ask A1», ^A2 «Ask A2»');
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([2, 2]);
  });

  test('says nothing while the machine has the agenda nudge off', async () => {
    const { clock, nudger, sent, files } = world({ enabled: false });
    clock.value = at(120);
    expect(await nudger().sweep()).toBe(0);
    expect(sent).toEqual([]);
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([0, 0]);
  });

  test('never nudges a ferret that is stopped or gone, and counts nothing for it', async () => {
    const { clock, nudger, sent, files } = world({ running: false });
    clock.value = at(120);
    expect(await nudger().sweep()).toBe(0);
    expect(sent).toEqual([]);
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([0, 0]);
  });

  test('a ferret that never answers is nudged at most the cap, across a restart on every sweep', async () => {
    const { clock, files, sent, nudger } = world();
    // A sweep every minute for ten days; a fresh nudger (a restarted daemon) each time, over the same counters.
    for (let minute = 0; minute <= 10 * 24 * 60; minute += 1) {
      clock.value = at(minute);
      await nudger().sweep();
    }
    expect(sent).toHaveLength(AGENDA_REST_NUDGE_LIMIT);
    expect(new Set(sent.map(one => one.sendId)).size).toBe(AGENDA_REST_NUDGE_LIMIT);
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([
      AGENDA_REST_NUDGE_LIMIT,
      AGENDA_REST_NUDGE_LIMIT,
    ]);
  });

  test('the counts are written before the send, so a send that may have been typed is never nudged again early', async () => {
    const { clock, files, sent, nudger, reserved } = world({ failSend: 'send_unconfirmed' });
    clock.value = at(31);
    const sweeper = nudger();
    expect(await sweeper.sweep()).toBe(0);
    expect(reserved).toEqual([['A1', 'A2']]);
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([1, 1]);
    clock.value = at(40);
    await sweeper.sweep();
    expect(sent).toEqual([]);
    expect(reserved).toHaveLength(1);
  });

  test('a send known to have typed nothing gives the count back, so the next sweep tries again', async () => {
    const { clock, files, state, nudger, failures, sent } = world({ failSend: 'send_refused' });
    clock.value = at(31);
    expect(await nudger().sweep()).toBe(0);
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([0, 0]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBeInstanceOf(NudgeSendFailure);

    state.failSend = undefined;
    clock.value = at(32);
    expect(await nudger().sweep()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  test('giving a count back restores an earlier nudge’s record and leaves a newer send’s alone', async () => {
    const { clock, files, state, nudger, ports } = world();
    clock.value = at(31);
    await nudger().sweep();
    const before = structuredClone(files.get(FERRET));
    state.failSend = 'composer_occupied';
    clock.value = at(95);
    await nudger().sweep();
    expect(files.get(FERRET)).toEqual(before);

    await ports.release(FERRET, 'another-send', { A1: undefined });
    expect(files.get(FERRET)).toEqual(before);
  });

  test('a failed give-back is swallowed, and the send failure is the one reported', async () => {
    const { clock, ports, failures } = world({ failSend: 'send_refused' });
    clock.value = at(31);
    const sweeper = new AgendaRestNudger(
      {
        ...ports,
        release: async () => {
          throw new Error('the state is damaged');
        },
      },
      'fy',
    );
    expect(await sweeper.sweep()).toBe(0);
    expect(failures).toHaveLength(1);
    expect((failures[0] as Error).name).toBe('NudgeSendFailure');
  });

  test('a send that throws something that is not a refusal keeps its count', async () => {
    const { clock, nudger, files, failures } = world({ failSend: new Error('the pane vanished') });
    clock.value = at(31);
    expect(await nudger().sweep()).toBe(0);
    expect(Object.values(files.get(FERRET) ?? {}).map(each => each.nudges)).toEqual([1, 1]);
    expect(failures).toHaveLength(1);
  });

  test('one ferret failing leaves the others nudged', async () => {
    const other = { ...resting('A9'), from: 'ms9zzzzz-12345678' };
    const { clock, sent, ports, rows, files } = world();
    rows.push(other);
    files.set('ms9zzzzz-12345678', { A9: seen() });
    clock.value = at(31);
    const sweeper = new AgendaRestNudger(
      {
        ...ports,
        records: async ferret => {
          if (ferret === FERRET) throw new Error('unreadable');
          return await ports.records(ferret);
        },
      },
      'fy',
    );
    expect(await sweeper.sweep()).toBe(1);
    expect(sent.map(one => one.ferret)).toEqual(['ms9zzzzz-12345678']);
  });

  test('an answer (the item goes back to the owner) ends the nudges', async () => {
    const { nudger, sent, rows } = world();
    rows.splice(0, rows.length, ...board(resting('A1', { waiting: 'owner' }), resting('A2', { waiting: 'owner' })));
    expect(await nudger().sweep()).toBe(0);
    expect(sent).toEqual([]);
  });

  test('a new rest (the owner replied again) starts its own clock and count when the daemon next sees it resting', async () => {
    const { clock, nudger, sent, rows, files } = world();
    clock.value = at(31);
    await nudger().sweep();
    rows.splice(0, rows.length, ...board(resting('A1', { waiting: 'owner' })));
    clock.value = at(100);
    await nudger().sweep();
    expect(files.has(FERRET)).toBe(false);
    rows.splice(0, rows.length, ...board(resting('A1')));
    clock.value = at(120);
    expect(await nudger().sweep()).toBe(0);
    clock.value = at(149);
    expect(await nudger().sweep()).toBe(0);
    clock.value = at(151);
    expect(await nudger().sweep()).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.sendId).toBe(`${AGENDA_REST_NUDGE_ID_PREFIX}${FERRET}-A1.${Date.parse(at(120))}.1`);
  });

  test('M3: raised at 09:00, the owner replies at 14:00: no nudge before 14:30', async () => {
    const { clock, nudger, sent, rows, files } = world();
    files.clear();
    rows.splice(0, rows.length, ...board(resting('A1', { waiting: 'owner' })));
    clock.value = at(300);
    await nudger().sweep();
    rows.splice(0, rows.length, ...board(resting('A1')));
    clock.value = at(300);
    await nudger().sweep();
    clock.value = at(329);
    expect(await nudger().sweep()).toBe(0);
    clock.value = at(331);
    expect(await nudger().sweep()).toBe(1);
    expect(sent).toHaveLength(1);
  });

  test('N1: under a truncated read a later rest still starts fresh (its record is dropped once it stops resting)', async () => {
    const { clock, nudger, sent, rows, files, state } = world();
    state.truncated = true;
    clock.value = at(31);
    await nudger().sweep();
    expect(sent).toHaveLength(1);
    rows.splice(0, rows.length, ...board(resting('A1', { waiting: 'owner' }), resting('A2', { waiting: 'owner' })));
    clock.value = at(60);
    await nudger().sweep();
    expect(files.has(FERRET)).toBe(false);
    rows.splice(0, rows.length, ...board(resting('A1'), resting('A2')));
    clock.value = at(300);
    expect(await nudger().sweep()).toBe(0);
    clock.value = at(331);
    expect(await nudger().sweep()).toBe(1);
  });

  test('M4: a truncated read prunes nobody’s counters but a removed ferret’s', async () => {
    const { clock, nudger, files, rows, state } = world();
    files.set('ms9zzzzz-12345678', { A9: seen() });
    state.roster = [FERRET, 'ms9zzzzz-12345678'];
    state.truncated = true;
    rows.splice(0, rows.length, ...board(resting('A1')));
    clock.value = at(1);
    await nudger().sweep();
    expect(Object.keys(files.get('ms9zzzzz-12345678') ?? {})).toEqual(['A9']);
    expect(Object.keys(files.get(FERRET) ?? {})).toEqual(['A1', 'A2']);
  });
});

describe('forgetting counters that can no longer count', () => {
  const OTHER = 'ms9zzzzz-12345678';
  const noted = (...ids: string[]): Record<string, RestNudgeRecord> =>
    Object.fromEntries(ids.map(id => [id, record()]));

  test('closing the last nudged item and sweeping drops its record, with nothing due and nobody nudged', async () => {
    const { clock, nudger, files, sent, rows } = world();
    clock.value = at(31);
    await nudger().sweep();
    expect(Object.keys(files.get(FERRET) ?? {})).toEqual(['A1', 'A2']);

    rows.splice(0, rows.length, ...board());
    clock.value = at(32);
    expect(await nudger().sweep()).toBe(0);

    expect(files.has(FERRET)).toBe(false);
    expect(sent).toHaveLength(1);
  });

  test('an item that is no longer resting loses its record while a resting one keeps its own', async () => {
    const { clock, nudger, files, rows } = world();
    clock.value = at(31);
    await nudger().sweep();

    rows.splice(0, rows.length, ...board(resting('A1'), resting('A2', { waiting: 'owner' })));
    clock.value = at(32);
    await nudger().sweep();

    expect(Object.keys(files.get(FERRET) ?? {})).toEqual(['A1']);
  });

  test('a removed or archived ferret’s records are gone, and a ferret still on the roster keeps its own', async () => {
    const { nudger, files, state, rows } = world();
    rows.push({ ...resting('A9'), from: OTHER });
    files.set(FERRET, noted('A1'));
    files.set(OTHER, noted('A9'));
    files.set('ms0gone0-00000000', noted('A1'));

    state.roster = [FERRET, OTHER];
    await nudger().sweep();

    expect([...files.keys()].sort()).toEqual([FERRET, OTHER].sort());
  });

  test('a ferret whose board has gone from the roster loses its records even though no board speaks for it', async () => {
    const { nudger, files, state } = world();
    files.set(OTHER, noted('A9'));
    state.roster = [FERRET];
    await nudger().sweep();
    expect(files.has(OTHER)).toBe(false);
  });

  test('a ferret on the roster with no open ask was read as empty: its counters go (a failed read rejects before any prune)', async () => {
    const { nudger, files, state, rows, pruneWrites } = world();
    files.set(OTHER, noted('A9'));
    rows.splice(0, rows.length, ...board());
    state.roster = [FERRET, OTHER];

    await nudger().sweep();

    expect(files.has(OTHER)).toBe(false);
    expect(pruneWrites).toHaveLength(1);
  });

  test('nothing changed means no write, however often the sweep runs', async () => {
    const { clock, nudger, pruneWrites } = world();
    clock.value = at(31);
    const sweeper = nudger();
    await sweeper.sweep();
    for (let minute = 32; minute < 60; minute += 1) {
      clock.value = at(minute);
      await sweeper.sweep();
    }
    expect(pruneWrites).toEqual([]);
  });

  test('one sweep that drops several things writes once', async () => {
    const { nudger, files, state, rows, pruneWrites } = world();
    rows.splice(0, rows.length, ...board(resting('A1')));
    files.set(FERRET, noted('A1', 'A2', 'A3'));
    files.set(OTHER, noted('A9'));
    state.roster = [FERRET];
    await nudger().sweep();
    expect(pruneWrites).toEqual([[FERRET]]);
    expect(Object.keys(files.get(FERRET) ?? {})).toEqual(['A1']);
  });

  test('is skipped while the nudge is off, and a prune that fails is reported without failing the sweep', async () => {
    const off = world({ enabled: false });
    off.files.set(OTHER, noted('A9'));
    await off.nudger().sweep();
    expect(off.files.has(OTHER)).toBe(true);

    const { clock, nudger, state, failures, sent } = world();
    state.rosterFails = true;
    clock.value = at(31);
    expect(await nudger().sweep()).toBe(1);
    expect(sent).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(String(failures[0])).toContain('the roster is unreadable');
    expect(PRUNE_SUBJECT).toBe('the rest-nudge counters');
  });

  test('a board that cannot be read at all fails the sweep before anything is dropped', async () => {
    const { ports, files } = world();
    files.set(OTHER, noted('A9'));
    const sweeper = new AgendaRestNudger(
      {
        ...ports,
        rows: async () => {
          throw new Error('the board is damaged');
        },
      },
      'fy',
    );
    await expect(sweeper.sweep()).rejects.toThrow('the board is damaged');
    expect(files.get(OTHER)).toEqual(noted('A9'));
  });

  test('pruneRecords hands back its own input when nothing is dropped, and drops an emptied ferret', () => {
    const all = { [FERRET]: noted('A1') };
    expect(pruneRecords(all, [FERRET], { [FERRET]: ['A1'] })).toBe(all);
    expect(pruneRecords(all, [FERRET], {})).toBe(all);
    const empty = { [FERRET]: {} };
    expect(pruneRecords(empty, [FERRET], { [FERRET]: [] })).toBe(empty);
    expect(pruneRecords(all, [FERRET], { [FERRET]: [] })).toEqual({});
    expect(pruneRecords(all, [], {})).toEqual({});
  });
});
