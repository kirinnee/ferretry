import { describe, expect, it } from 'bun:test';
import type { PackRow, PackTable } from '../../../../contract/index.ts';
import {
  cachePercent,
  defaultHideEnded,
  depthsOf,
  formatCost,
  formatTokens,
  formatTotalCost,
  heldBack,
  hiddenNote,
  MANY_MEMBERS,
  membersOf,
  percentOf,
  prChip,
  reportsOf,
  shortModel,
  sinceWords,
  stateWord,
  taskRef,
  toneOf,
  tokenFloor,
  totalWhy,
  totalsOf,
  treeOf,
  visibleMembers,
} from '../../../../app/lib/pack-model.ts';
import {
  bigPack,
  hiddenPack,
  INES,
  instantAgo,
  MARA,
  mockupPack,
  ODO,
  PACK_NOW,
  pendingPack,
  readingPack,
  TOBI,
  usageOffPack,
  WREN,
  zeroPack,
} from '../../support/pack-fixtures.ts';

describe('the words and figures', () => {
  it('names each state the way Info › Sub-ferrets does', () => {
    expect([TOBI, WREN, INES, ODO].map(stateWord)).toEqual(['Working', 'Needs you', 'Waiting', 'Ended']);
    expect(toneOf({ ...TOBI, ferretState: 'starting' })).toBe('starting');
    expect(stateWord({ ...TOBI, ferretState: 'starting' })).toBe('Starting');
  });
  it('writes tokens in three significant figures', () => {
    expect([812, 21_300, 70_200, 825_000, 7_970_000, 20_300_000].map(formatTokens)).toEqual([
      '812',
      '21.3k',
      '70.2k',
      '825k',
      '7.97M',
      '20.3M',
    ]);
  });
  it('never writes a price under a cent as zero', () => {
    expect(formatCost(8.834)).toBe('$8.83');
    expect(formatCost(0.001)).toBe('<$0.01');
    expect(formatCost(0)).toBe('$0.00');
  });
  it('divides only when there is something to divide', () => {
    expect(percentOf(1, 0)).toBeUndefined();
    expect(percentOf(93, 100)).toBe(93);
    expect(cachePercent(TOBI)).toBe(91);
    const { spend: _spend, ...unmeasured } = TOBI;
    expect(cachePercent(unmeasured as PackRow)).toBeUndefined();
  });
  it('shortens a model name and leaves a foreign one alone', () => {
    expect(shortModel('claude-opus-5-5')).toBe('Opus 5.5');
    expect(shortModel('claude-sonnet-5-5-20261001')).toBe('Sonnet 5.5');
    expect(shortModel('gpt-6.2-sol')).toBe('gpt-6.2-sol');
  });
  it('says the PR in one chip', () => {
    const pr = (extra: Partial<NonNullable<PackRow['pr']>>) => ({
      ...(TOBI.pr as NonNullable<PackRow['pr']>),
      ...extra,
    });
    expect(prChip(pr({ state: 'merged' }))).toEqual({ label: '#3874 · merged', tone: 'merged' });
    expect(prChip(pr({ state: 'closed' })).tone).toBe('neutral');
    expect(prChip(pr({ state: 'unknown' })).label).toContain('state unknown');
    expect(prChip(pr({ draft: true })).label).toBe('#3874 · draft');
    expect(prChip(pr({ checks: 'failing' }))).toEqual({ label: '#3874 · CI failing', tone: 'err' });
    expect(prChip(pr({ checks: 'passing' })).tone).toBe('ok');
    expect(prChip(pr({ checks: 'pending' })).tone).toBe('warn');
    expect(prChip(pr({ checks: 'none' })).label).toBe('#3874 · open');
  });
  it('reads the task when present', () => {
    expect(taskRef(TOBI)).toBe('&F11924');
    expect(taskRef({ ...TOBI, task: undefined })).toBeUndefined();
  });
});

describe('totals', () => {
  it('sums what was measured and counts what it left out', () => {
    const totals = totalsOf(membersOf(mockupPack()));
    expect(totals).toMatchObject({ members: 5, working: 2, needsYou: 1, idle: 1, done: 1, turns: 29 });
    expect(totals.costUsd).toBeCloseTo(19.53, 2);
    expect(totals.unpriced).toBe(0);
    const { spend: _spend, ...bare } = WREN;
    const partial = totalsOf([
      TOBI,
      bare as PackRow,
      { ...INES, spend: { ...(INES.spend as NonNullable<PackRow['spend']>), costUsd: undefined } },
      { ...TOBI, ferretState: 'starting' },
    ]);
    expect(partial).toMatchObject({ unmeasured: 1, unpriced: 2, starting: 1 });
  });
});

describe('a total exists only over readings', () => {
  const all = (table: PackTable) => membersOf(table);
  it('has no cost, no token total and no ≥ when nothing was read yet (a cold first load)', () => {
    const totals = totalsOf(all(pendingPack()));
    expect(totals).toMatchObject({ measured: 0, priced: 0, costUsd: 0, inputTokens: 0 });
    expect(formatTotalCost(totals)).toBeUndefined();
    expect(tokenFloor(totals)).toBeUndefined();
    expect(totalWhy(all(pendingPack()))).toContain('Usage has not read this session yet');
  });
  it('says Usage is off, once, when that is every member’s reason', () => {
    const members = all(usageOffPack());
    expect(formatTotalCost(totalsOf(members))).toBeUndefined();
    expect(totalWhy(members)).toBe('Usage is off, so no spend is read.');
  });
  it('names the first reason and counts the others when the members disagree', () => {
    const [mara, tobi, ...rest] = all(pendingPack());
    const mixed = [mara, { ...tobi, spendWhy: 'Its transcript is gone.' }, ...rest] as PackRow[];
    expect(totalWhy(mixed)).toMatch(/\(and 1 other reason\)$/u);
    const three = [mara, { ...tobi, spendWhy: 'A.' }, { ...rest[0], spendWhy: 'B.' }, { ...rest[1], spendWhy: 'C.' }];
    expect(totalWhy(three as PackRow[])).toBe(
      'Usage has not read this session yet; it is queued and will show on a later refresh. (and 3 other reasons)',
    );
  });
  it('says only that nothing was read when no member gave a reason, and that it is not shown when all are hidden', () => {
    const bare = [{ ...WREN, spend: undefined, spendWhy: undefined }] as PackRow[];
    expect(totalWhy(bare)).toBe('Nothing has been read for these ferrets yet.');
    expect(totalWhy([{ ...WREN, spend: undefined, spendHidden: true }])).toBe('Not shown to this device.');
    expect(totalWhy([])).toBe('Nothing has been read for these ferrets yet.');
  });
  it('shows a genuine zero as a plain zero: measured, priced, and no floor', () => {
    const totals = totalsOf(all(zeroPack()));
    expect(totals).toMatchObject({ measured: 2, priced: 2, unmeasured: 0 });
    expect(formatTotalCost(totals)).toBe('$0.00');
    expect(tokenFloor(totals)).toBe('');
  });
  it('is a floor only with at least one real reading: one measured member and one pending is ≥', () => {
    const [, tobi, , wren] = all(readingPack());
    const totals = totalsOf([tobi as PackRow, wren as PackRow, ODO]);
    expect(totals.measured).toBeGreaterThan(0);
    expect(formatTotalCost(totals)?.startsWith('≥')).toBe(true);
    expect(tokenFloor(totals)).toBe('≥');
  });
});

describe('members whose spend this device may not read', () => {
  it('counts them as ferrets, leaves them out of every sum, and says so', () => {
    const totals = totalsOf(membersOf(hiddenPack()));
    expect(totals).toMatchObject({ members: 5, hidden: 3, unmeasured: 0, unpriced: 0, floors: 0 });
    expect(totals.costUsd).toBeCloseTo(TOBI.spend!.costUsd! + INES.spend!.costUsd!, 5);
    expect(hiddenNote(totals)).toBe('3 ferrets are not shown to this device and left out of this total');
    expect(hiddenNote(totalsOf([{ ...WREN, spend: undefined, spendHidden: true }]))).toBe(
      '1 ferret is not shown to this device and left out of this total',
    );
    expect(hiddenNote(totalsOf(membersOf(mockupPack())))).toBeUndefined();
  });
});

describe('what is shown', () => {
  it('lists the asked ferret first, and tolerates a table with none', () => {
    expect(membersOf(mockupPack()).map(member => member.name)).toEqual(['mara', 'tobi', 'ines', 'wren', 'odo']);
    expect(membersOf({ ...mockupPack(), self: undefined }).map(member => member.name)).toEqual([
      'tobi',
      'ines',
      'wren',
      'odo',
    ]);
  });
  it('hides ended ferrets by default only in a big pack that has some', () => {
    expect(defaultHideEnded(mockupPack())).toBe(false);
    expect(defaultHideEnded(bigPack(60, 300))).toBe(true);
    expect(defaultHideEnded(bigPack(MANY_MEMBERS + 5, 0))).toBe(false);
  });
  it('keeps an ended ferret that has a live one below it, so the tree stays whole', () => {
    const lead = {
      ...TOBI,
      id: 'a',
      name: 'a',
      state: 'ended' as const,
      ferretState: 'stopped' as const,
      parent: 'f-mara',
    };
    const child = { ...INES, id: 'b', name: 'b', parent: 'a', state: 'running' as const };
    const gone = { ...ODO, id: 'c', name: 'c', parent: 'f-mara' };
    const { shown, hidden } = visibleMembers([MARA, lead, child, gone], true);
    expect(shown.map(member => member.id)).toEqual(['f-mara', 'a', 'b']);
    expect(hidden).toBe(1);
    expect(visibleMembers([MARA, gone], false)).toEqual({ shown: [MARA, gone], hidden: 0 });
    // The ferret the page is for is never hidden, even when it has ended itself.
    const ended = { ...MARA, state: 'ended' as const };
    expect(visibleMembers([ended, gone], true).shown.map(member => member.id)).toEqual(['f-mara']);
  });
  it('hangs a helper whose lead is not shown from the root, and cuts a repeat', () => {
    const orphan = { ...INES, parent: 'nobody' };
    const tree = treeOf([MARA, orphan, orphan, { ...TOBI, parent: 'f-tobi' }]);
    expect(tree.root).toBe('f-mara');
    expect(tree.nodes.get('f-mara')?.children).toEqual(['f-ines', 'f-tobi']);
    expect(treeOf([]).root).toBeUndefined();
    expect([...depthsOf(membersOf(mockupPack()))]).toEqual([
      ['f-mara', 0],
      ['f-tobi', 1],
      ['f-odo', 1],
      ['f-ines', 2],
      ['f-wren', 2],
    ]);
    expect(depthsOf([]).size).toBe(0);
  });
  it('lists the newest report first, a tie by name', () => {
    expect(reportsOf(membersOf(mockupPack())).map(member => member.name)).toEqual([
      'tobi',
      'mara',
      'wren',
      'ines',
      'odo',
    ]);
    const tie = { ...INES, last: TOBI.last };
    expect(reportsOf([tie, TOBI]).map(member => member.name)).toEqual(['ines', 'tobi']);
  });
  it('says how many a bounded list left out', () => {
    expect(heldBack(5, 5, 'ferrets')).toBeUndefined();
    expect(heldBack(60, 360, 'ferrets')).toBe('300 more ferrets not shown');
  });
  it('writes how long ago in the log’s words', () => {
    const at = (minutes: number) => instantAgo(minutes);
    expect(sinceWords(at(0), PACK_NOW)).toBe('now');
    expect(sinceWords(at(38), PACK_NOW)).toBe('38m');
    expect(sinceWords(at(131), PACK_NOW)).toBe('2h 11m');
    expect(sinceWords(at(60 * 49), PACK_NOW)).toBe('2d');
    expect(sinceWords('not a time', PACK_NOW)).toBe('—');
  });
});
