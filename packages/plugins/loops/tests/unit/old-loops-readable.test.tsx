/**
 * THE LOOP THAT IS GONE LEAVES ITS ROWS, AND THEY STAY READABLE. The rows in `../fixtures/old-loop-rows.json` were written by the old
 * runner itself (dumped from its last version, invented words only): one loop that passed in its second round, one with a review under
 * way, and one that passed while nobody could be told. They are read here the way a person reads them: on the task's page and with
 * `fy round show` and `fy round status`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import type { TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { testPluginClient } from '@ferretry/kernel/testing';
import { createLoopPanel } from '../../app/views/loop-part.tsx';
import { createRoundsPanel } from '../../app/views/round-detail.tsx';
import { buildRoundVerbs } from '../../cli/lib/round-commands.ts';
import { buildRunVerbs } from '../../cli/lib/run-commands.ts';
import rows from '../fixtures/old-loop-rows.json';
import { type RebuildRig, rebuildRig } from '../support/rebuild-rig.ts';
import { HEAD_A, HEAD_B } from '../support/rounds-facts.ts';
import { rig } from '../support/rounds-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

type Row = Readonly<Record<string, string | number | null>>;
type Tables = Readonly<Record<string, readonly Row[]>>;
const OLD = rows as unknown as Readonly<Record<'finished' | 'running' | 'untold', Tables>>;

/** Every table of the database that has rows, whole. */
const rowsOf = (r: Pick<RebuildRig, 'w'>): Tables => {
  const names = r.w.db.rows<{ name: string }>(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return Object.fromEntries(
    names
      .map(({ name }) => [name, r.w.db.rows<Row>(`SELECT * FROM "${name}"`)] as const)
      .filter(each => each[1].length > 0),
  );
};

/** All of a row but these cells. */
const without = (row: Row | undefined, ...names: readonly string[]): Row =>
  Object.fromEntries(Object.entries(row ?? {}).filter(([name]) => !names.includes(name)));

/** A computer that has these rows of an older program and nothing else. */
const left = <R extends Pick<RebuildRig, 'w'>>(r: R, tables: Tables): R => {
  r.w.db.exec('DELETE FROM round_runs');
  for (const [table, rows] of Object.entries(tables))
    for (const row of rows) {
      const cells = Object.entries(row);
      r.w.db.exec(
        `INSERT INTO ${table} (${cells.map(([name]) => name).join(', ')}) VALUES (${cells.map(() => '?').join(', ')})`,
        cells.map(([, value]) => value),
      );
    }
  return r;
};

const typed = async (r: RebuildRig, verb: 'round show' | 'round status', round?: string): Promise<string> => {
  const out: string[] = [];
  const io: TerminalIo = { out: text => out.push(text), err: text => out.push(text), isTty: false };
  const invocation = { args: ['F12'], options: round === undefined ? {} : { round } } as unknown as VerbInvocation;
  const client = testPluginClient(r.w.host);
  const verbs = { ...buildRoundVerbs(client, io), ...buildRunVerbs(client, io) };
  expect(await verbs[verb](invocation)).toBe(0);
  return out.join('');
};

const page = async (r: RebuildRig): Promise<string> => {
  const client = testPluginClient(r.w.host);
  const [Rounds, Loop] = [createRoundsPanel(client), createLoopPanel(client)];
  mounted = await mount(
    <>
      <Loop subject="F12" />
      <Rounds subject="F12" />
    </>,
  );
  await interact(async () => {
    await Bun.sleep(20);
  });
  return mounted.container.textContent ?? '';
};

describe('a loop of the kind that is gone', () => {
  test('that passed is read on the page and by fy, round by round, and nothing of it is written again', async () => {
    const r = left(await rebuildRig(), OLD.finished);
    const before = rowsOf(r);

    await r.tick();
    r.restart();
    await r.tick();

    const last = await typed(r, 'round show');
    expect(last).toContain('F12 round 2 of 2');
    expect(last).toContain(HEAD_B);
    const first = await typed(r, 'round show', '1');
    expect(first).toContain(HEAD_A);
    expect(first).toContain('fnd-1  iss-1  high rules');
    expect(first).toContain('a blank name writes a row');
    expect(await typed(r, 'round status')).toContain('an older kind, which is gone: only to read');
    const shown = await page(r);
    expect(shown).toContain('passed');
    expect(shown).toContain('a word could be shorter');
    expect(shown).not.toContain('could not be read');
    expect(rowsOf(r)).toEqual(before);
  });

  test('that was running is ended once, with every row it had still there and still read', async () => {
    const r = left(await rebuildRig(), OLD.running);
    const before = rowsOf(r);
    expect(await page(r)).toContain('a blank name writes a row');
    await mounted?.unmount();

    await r.tick();
    r.restart();
    await r.tick();

    const after = rowsOf(r);
    for (const [table, rows] of Object.entries(before)) {
      // Only the run and its open round say something new: that they are over.
      if (table === 'round_runs' || table === 'rounds') continue;
      for (const row of rows) expect(after[table] ?? [], table).toContainEqual(row);
    }
    const [run] = before.round_runs ?? [];
    const [ended] = after.round_runs ?? [];
    expect(after.round_runs).toHaveLength(1);
    expect(without(ended, 'state', 'reason', 'ended_at')).toEqual(without(run, 'state', 'reason', 'ended_at'));
    expect(ended?.state).toBe('stopped');
    const [open] = before.rounds ?? [];
    const [closed] = after.rounds ?? [];
    expect(after.rounds).toHaveLength(1);
    expect(without(closed, 'state', 'ended_at', 'rev')).toEqual(without(open, 'state', 'ended_at', 'rev'));
    expect(closed?.state).toBe('closed');
    expect(await typed(r, 'round show')).toContain('fnd-1  iss-1  high rules');
    const shown = await page(r);
    expect(shown).toContain('an update took this older kind of loop away');
    expect(shown).toContain('a blank name writes a row');
  });

  test('that passed while nobody could be told is still told to its lead, once', async () => {
    const r = left(await rig(), OLD.untold);
    r.fakes.advance(60 * 60_000);
    await r.look(2);
    r.restart();
    await r.look(2);

    expect(r.fakes.sent.map(({ ferret }) => ferret)).toEqual(['fy-lead']);
    expect(r.fakes.sent[0]?.message).toContain(HEAD_A.slice(0, 8));
    expect(rowsOf(r).round_outbox).toMatchObject([{ kind: 'pass', sent: 1, done: 1 }]);
  });
});
