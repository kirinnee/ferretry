import { describe, expect, test } from 'bun:test';
import type { ApiRequest, SessionPrincipal, SyncRecord } from '@ferretry/kernel/contract';
import {
  AGENDA_OBJECT,
  AgendaSummarySource,
  type AgendaCountRow,
  summaryDocument,
} from '../../../../daemon/lib/sync/agenda-summary.ts';

/** The value, or a failed test that says it was missing. */
const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('expected a value');
  return value;
};

const device = { principal: { kind: 'device' } as unknown as SessionPrincipal } as ApiRequest;
const row = (
  kind: string,
  waiting: AgendaCountRow['waiting'],
  n: number,
  newest = '2026-12-01T00:00:00.000Z',
): AgendaCountRow => ({
  kind,
  waiting,
  n,
  newest,
});

describe('summaryDocument', () => {
  test("counts by who the asks wait on, the owner's by kind, and when the newest of the owner's was raised", () => {
    expect(
      summaryDocument([
        row('yesno', 'owner', 2, '2026-12-02T00:00:00.000Z'),
        row('task', 'owner', 1, '2026-12-05T00:00:00.000Z'),
        row('yesno', 'ferret', 4, '2026-12-09T00:00:00.000Z'),
        row('notice', 'snoozed', 3),
      ]),
    ).toEqual({
      owner: 3,
      ferret: 4,
      snoozed: 3,
      kinds: { yesno: 2, task: 1 },
      newest: '2026-12-05T00:00:00.000Z',
    });
  });

  test('two groups of one kind add up, and an empty agenda is zeros with no newest', () => {
    expect(
      summaryDocument([row('task', 'owner', 1), row('task', 'owner', 2, '2026-11-01T00:00:00.000Z')]),
    ).toMatchObject({
      kinds: { task: 3 },
      newest: '2026-12-01T00:00:00.000Z',
    });
    expect(summaryDocument([])).toEqual({ owner: 0, ferret: 0, snoozed: 0, kinds: {} });
  });
});

function rig(counts: () => Promise<readonly AgendaCountRow[]>) {
  const timers: (() => void)[] = [];
  const warnings: string[] = [];
  const waits: { run: () => void; ms: number }[] = [];
  const source = new AgendaSummarySource({
    count: counts,
    epoch: 3,
    defer: run => void timers.push(run),
    after: (run, ms) => void waits.push({ run, ms }),
    warn: message => void warnings.push(message),
  });
  return { source, timers, warnings, waits };
}

describe('AgendaSummarySource', () => {
  test('before the first load the object is not there: no head, no guard', () => {
    const { source } = rig(async () => []);
    expect(source.kind).toBe('agenda');
    expect(source.head(AGENDA_OBJECT)).toBeUndefined();
    expect(source.allows(AGENDA_OBJECT, device)).toBe(false);
  });

  test("after a load the owner's device may follow it, and nobody else; other ids are not served", async () => {
    const { source } = rig(async () => [row('yesno', 'owner', 1)]);
    await source.load();
    expect(source.allows(AGENDA_OBJECT, device)).toBe(true);
    expect(source.allows('agenda:other', device)).toBe(false);
    expect(source.allows(AGENDA_OBJECT, {} as ApiRequest)).toBe(false);
    expect(source.head(AGENDA_OBJECT)?.epoch).toBe(3);
    expect(source.snapshot(AGENDA_OBJECT, 10_000)?.page).toMatchObject({ owner: 1 });
    expect(source.head('agenda:other')).toBeUndefined();
  });

  test('a change reloads once per tick and tells followers one patch', async () => {
    let owner = 1;
    const { source, timers } = rig(async () => [row('yesno', 'owner', owner)]);
    await source.load();
    const from = must(source.head(AGENDA_OBJECT));
    const heard: SyncRecord[] = [];
    source.follow(AGENDA_OBJECT, record => heard.push(record));
    owner = 2;
    source.changed();
    source.changed();
    source.changed();
    expect(timers).toHaveLength(1);
    must(timers.splice(0)[0])();
    await Bun.sleep(0);
    expect(heard).toHaveLength(1);
    expect(heard[0]?.change).toMatchObject({ op: 'patch' });
    expect(source.since(AGENDA_OBJECT, from, 5)).toHaveLength(1);
    // Nothing moved on the next reload: no record.
    source.changed();
    must(timers.splice(0)[0])();
    await Bun.sleep(0);
    expect(heard).toHaveLength(1);
  });

  test('a change that lands during a load asks for one more read, never two at once', async () => {
    let reads = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const { source } = rig(async () => {
      reads += 1;
      if (reads === 1) await gate;
      return [row('yesno', 'owner', reads)];
    });
    const first = source.load();
    await source.load();
    expect(reads).toBe(1);
    release();
    await first;
    expect(reads).toBe(2);
    expect(source.snapshot(AGENDA_OBJECT, 10_000)?.page).toMatchObject({ owner: 2 });
  });

  test('a read that fails says so and keeps the last good summary; a later one recovers', async () => {
    let fail = false;
    const { source, warnings } = rig(async () => {
      if (fail) throw new Error('the asks database is closed');
      return [row('yesno', 'owner', 1)];
    });
    await source.load();
    fail = true;
    await source.load();
    expect(warnings).toEqual(['the agenda summary could not be read: the asks database is closed']);
    expect(source.snapshot(AGENDA_OBJECT, 10_000)?.page).toMatchObject({ owner: 1 });
    fail = false;
    await source.load();
    expect(warnings).toHaveLength(1);

    const odd = rig(async () => {
      throw 'plain text';
    });
    await odd.source.load();
    expect(odd.warnings).toEqual(['the agenda summary could not be read yet: plain text']);
  });

  test('the kernel waits on ready until the first count is in; a first count that fails is tried again with a growing wait, said once', async () => {
    let fail = true;
    const { source, warnings, waits } = rig(async () => {
      if (fail) throw new Error('not open yet');
      return [row('yesno', 'owner', 1)];
    });
    let ready = false;
    void source.ready().then(() => {
      ready = true;
    });
    await source.load();
    await source.load();
    expect(ready).toBe(false);
    expect(warnings).toEqual(['the agenda summary could not be read yet: not open yet']);
    expect(waits.map(wait => wait.ms)).toEqual([1000, 2000]);
    fail = false;
    waits[1]?.run();
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    expect(ready).toBe(true);
    expect(source.allows(AGENDA_OBJECT, device)).toBe(true);
  });
});
