/** FAKE PACKS for the Pack view's tests and screenshots: invented names, no real data. The five-ferret pack is the mockup's. */
import type { Instant } from '@ferretry/std';
import type { PackEvents, PackMessages, PackRow, PackSelfRow, PackTable } from '../../../contract/index.ts';

export const PACK_NOW = Date.parse('2026-12-20T12:00:00.000Z');
export const instantAgo = (minutes: number): Instant => new Date(PACK_NOW - minutes * 60_000).toISOString() as Instant;

type Extra = Partial<Omit<PackRow, 'id' | 'name'>>;

const spend = (inM: number, outK: number, cachePct: number, turns: number, cost: number): PackRow['spend'] => {
  const input = Math.round(inM * 1_000_000);
  return {
    inputTokens: input,
    outputTokens: Math.round(outK * 1_000),
    cachedInputTokens: Math.round((input * cachePct) / 100),
    turns,
    costUsd: cost,
  };
};

const row = (id: string, name: string, extra: Extra): PackRow => ({
  id,
  name,
  depth: 1,
  model: 'claude-sonnet-5-5',
  state: 'running',
  ferretState: 'working',
  ...extra,
});

export const MARA: PackSelfRow = {
  ...row('f-mara', 'mara', {
    model: 'claude-opus-5-5',
    task: { ref: '&F11920' },
    pr: { number: 3871, url: 'https://example.test/pull/3871', state: 'open', draft: false, checks: 'passing' },
    spend: spend(7.97, 70.2, 93, 9, 8.83),
    context: { percent: 81, basis: 'now' },
    last: {
      at: instantAgo(18),
      source: 'message',
      text: 'odo’s review of #3868 is merged. Waiting on tobi’s tests, then I fold #3874 and #3875 into #3871.',
    },
  }),
  depth: 0,
};

export const TOBI = row('f-tobi', 'tobi', {
  parent: 'f-mara',
  task: { ref: '&F11924' },
  pr: { number: 3874, url: 'https://example.test/pull/3874', state: 'open', draft: false, checks: 'failing' },
  spend: spend(8.05, 75.0, 91, 9, 5.98),
  context: { percent: 84, basis: 'now' },
  last: {
    at: instantAgo(1),
    source: 'note',
    text: 'Fixed 2 of 3 failing webhook tests. The retry-signature test still fails on 5 s clock skew.',
  },
});
export const INES = row('f-ines', 'ines', {
  parent: 'f-tobi',
  depth: 2,
  state: 'waiting',
  ferretState: 'idle',
  task: { ref: '&F11926' },
  pr: { number: 3875, url: 'https://example.test/pull/3875', state: 'open', draft: true, checks: 'none' },
  spend: spend(1.53, 21.3, 88, 4, 1.39),
  context: { percent: 46, basis: 'now' },
  last: {
    at: instantAgo(84),
    source: 'note',
    text: 'Draft #3875 is up: idempotency-key table plus migration. Idle until tobi’s tests are green.',
  },
});
export const WREN = row('f-wren', 'wren', {
  parent: 'f-tobi',
  depth: 2,
  model: 'claude-opus-5-5',
  state: 'needs-you',
  ferretState: 'idle',
  task: { ref: '&F11927' },
  spend: spend(1.92, 25.8, 89, 4, 2.63),
  context: { percent: 50, basis: 'now' },
  last: {
    at: instantAgo(71),
    source: 'message',
    text: 'Two migration orders are safe: backfill first, or dual-write first? I need your call.',
  },
});
export const ODO = row('f-odo', 'odo', {
  parent: 'f-mara',
  model: 'gpt-6.2-sol',
  state: 'ended',
  ferretState: 'stopped',
  endedAt: instantAgo(156),
  task: { ref: '&F11925' },
  pr: { number: 3868, url: 'https://example.test/pull/3868', state: 'merged', draft: false, checks: 'passing' },
  spend: spend(0.825, 17.1, 87, 3, 0.7),
  context: { percent: 25, basis: 'last' },
  last: { at: instantAgo(156), source: 'note', text: 'Reviewed #3868: 2 nits, 0 blockers. Approved.' },
});

const base = { root: { id: 'f-mara', name: 'mara' }, at: instantAgo(0), endedWindowMs: 7_200_000 } as const;

/** The mockup's pack: EVERY ferret priced, the ones still at work with their cost so far (the reader marks those `~`). */
export const mockupPack = (): PackTable => ({ ...base, self: MARA, rows: [TOBI, INES, WREN, ODO] });

const without = <Row extends PackRow>(member: Row): Omit<Row, 'spend'> => {
  const { spend: _spend, ...rest } = member;
  return rest;
};

/**
 * The pack while Usage is still reading it: tobi's session is queued (pending), ines's is read only so far (partial, a floor),
 * wren's cannot be read (unreadable), and odo's has two calls no rate covers (a floor). Each says why in a sentence.
 */
export const readingPack = (): PackTable => ({
  ...base,
  self: MARA,
  rows: [
    {
      ...without(TOBI),
      spendWhy: 'Usage has not read this session yet; it is queued and will show on a later refresh.',
    },
    {
      ...INES,
      spend: {
        ...(INES.spend as NonNullable<PackRow['spend']>),
        partial: 'Usage has read about 40% of this transcript so far.',
      },
    },
    { ...without(WREN), spendWhy: 'Its transcript could not be read: the file is gone.' },
    {
      ...ODO,
      spend: {
        ...(ODO.spend as NonNullable<PackRow['spend']>),
        unpricedCalls: 2,
        costWhy: 'No rate for gpt-6.2-sol on 2 of its calls.',
      },
    },
  ],
});

export const mockupEvents = (): PackEvents => ({
  root: base.root,
  at: instantAgo(0),
  total: 7,
  // True now, with no time of their own: a failing check and a question waiting on you.
  status: [
    { ferret: 'f-wren', kind: 'asked', text: 'wren is waiting on you' },
    { ferret: 'f-tobi', kind: 'ci-failing', text: 'tobi’s #3874: CI failing' },
  ],
  statusTotal: 2,
  events: [
    { at: instantAgo(84), ferret: 'f-ines', kind: 'pr-opened', text: 'ines opened draft #3875' },
    { at: instantAgo(131), ferret: 'f-wren', kind: 'started', text: 'tobi started wren' },
    { at: instantAgo(136), ferret: 'f-ines', kind: 'started', text: 'tobi started ines' },
    { at: instantAgo(156), ferret: 'f-odo', kind: 'merged', text: 'odo’s #3868 merged' },
    { at: instantAgo(156), ferret: 'f-odo', kind: 'ended', text: 'odo finished' },
    { at: instantAgo(173), ferret: 'f-odo', kind: 'started', text: 'mara started odo' },
    { at: instantAgo(182), ferret: 'f-tobi', kind: 'started', text: 'mara started tobi' },
  ],
});

/** Who wrote to whom in the mockup pack: a lead briefing its helpers, a sibling note, a person, and two that did not arrive. */
export const mockupMessages = (): PackMessages => {
  const ferret = (id: string, name: string) => ({ kind: 'ferret' as const, id, name });
  const to = (id: string, name: string) => ({ id, name });
  return {
    root: base.root,
    at: instantAgo(0),
    members: [
      { id: 'f-mara', name: 'mara' },
      { id: 'f-tobi', name: 'tobi' },
      { id: 'f-ines', name: 'ines' },
      { id: 'f-wren', name: 'wren' },
      { id: 'f-odo', name: 'odo' },
    ],
    total: 7,
    messages: [
      {
        id: 'f-wren/m7',
        at: instantAgo(5),
        from: ferret('f-ines', 'ines'),
        to: to('f-wren', 'wren'),
        outcome: 'waiting',
      },
      {
        id: 'f-mara/m6',
        at: instantAgo(12),
        from: ferret('f-tobi', 'tobi'),
        to: to('f-mara', 'mara'),
        outcome: 'delivered',
      },
      {
        id: 'f-ines/m5',
        at: instantAgo(40),
        from: ferret('f-wren', 'wren'),
        to: to('f-ines', 'ines'),
        outcome: 'unsure',
      },
      {
        id: 'f-odo/m4',
        at: instantAgo(90),
        from: ferret('f-mara', 'mara'),
        to: to('f-odo', 'odo'),
        outcome: 'not-delivered',
      },
      {
        id: 'f-tobi/m3',
        at: instantAgo(120),
        from: ferret('f-mara', 'mara'),
        to: to('f-tobi', 'tobi'),
        outcome: 'delivered',
      },
      { id: 'f-mara/m2', at: instantAgo(150), from: { kind: 'owner' }, to: to('f-mara', 'mara'), outcome: 'delivered' },
      {
        id: 'f-odo/m1',
        at: instantAgo(170),
        from: ferret('f-mara', 'mara'),
        to: to('f-odo', 'odo'),
        outcome: 'delivered',
      },
    ],
    ferretryTotal: 3,
    fromOutsideTotal: 0,
    unreadable: 0,
    notRead: 0,
  };
};

/**
 * A big pack, as the owner's real lead is: `live` working ferrets (a few leads, the rest their helpers) and `ended`
 * finished ones under them. Names are `w00…`, `d000…`; every figure is invented.
 */
export const bigPack = (live = 60, ended = 300): PackTable => {
  const leads = 6;
  const rows: PackRow[] = [];
  for (let index = 0; index < leads; index += 1)
    rows.push(
      row(`f-lead${index}`, `lead${index}`, {
        parent: 'f-mara',
        spend: spend(2, 30, 90, 5, 4.2),
        context: { percent: 30 + index * 10, basis: 'now' },
      }),
    );
  for (let index = 0; index < live - leads; index += 1) {
    const parent = `f-lead${index % leads}`;
    rows.push(
      row(`f-w${index}`, `w${String(index).padStart(2, '0')}`, {
        parent,
        depth: 2,
        task: { ref: `&F${12000 + index}` },
        spend: spend(0.5 + (index % 7) / 10, 8, 80 + (index % 15), 2 + (index % 5), 1.2 + (index % 7) / 10),
        context: { percent: 10 + ((index * 7) % 80), basis: 'now' },
        last: {
          at: instantAgo(1 + index),
          source: 'note',
          text: `Working on part ${index}: reading the module and its tests.`,
        },
      }),
    );
  }
  for (let index = 0; index < ended; index += 1)
    rows.push(
      row(`f-d${index}`, `d${String(index).padStart(3, '0')}`, {
        parent: `f-lead${index % leads}`,
        depth: 2,
        state: 'ended',
        ferretState: 'stopped',
        endedAt: instantAgo(20 + index),
        spend: spend(0.3, 5, 85, 2, 0.12),
        context: { percent: 40, basis: 'last' },
      }),
    );
  return { ...base, self: MARA, rows };
};

/** What a helper (not the lead) is sent: the lead's and its siblings' spend is not for this caller, so no number came for them. */
export const hiddenPack = (): PackTable => ({
  ...base,
  self: { ...without(MARA), spendWhy: 'Not shown to this device.', spendHidden: true },
  rows: [
    TOBI,
    INES,
    { ...without(WREN), spendWhy: 'Not shown to this device.', spendHidden: true },
    { ...without(ODO), spendWhy: 'Not shown to this device.', spendHidden: true },
  ],
});

const unread = (member: PackRow | PackSelfRow, why: string) => ({ ...without(member), spendWhy: why });

/** The pack on a cold first load: Usage has queued every session and read none, so no member has a number. */
export const pendingPack = (): PackTable => {
  const queued = 'Usage has not read this session yet; it is queued and will show on a later refresh.';
  return {
    ...base,
    self: unread(MARA, queued) as PackSelfRow,
    rows: [TOBI, INES, WREN, ODO].map(member => unread(member, queued) as PackRow),
  };
};

/** The pack with Usage off: every row says so and none has a number. */
export const usageOffPack = (): PackTable => {
  const off = 'Usage is off, so no spend is read.';
  return {
    ...base,
    self: unread(MARA, off) as PackSelfRow,
    rows: [TOBI, INES, WREN, ODO].map(member => unread(member, off) as PackRow),
  };
};

/** A pack that really spent nothing: every session was read, and every one came to zero. */
export const zeroPack = (): PackTable => {
  const nothing = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, turns: 0, costUsd: 0 };
  const done = (member: PackRow): PackRow => ({ ...member, state: 'ended', ferretState: 'stopped', spend: nothing });
  return { ...base, self: { ...MARA, state: 'ended', ferretState: 'stopped', spend: nothing }, rows: [done(TOBI)] };
};

/**
 * The mockup pack opened on `mara`, who was started by `bea`, who was started by `ada` (a lead nobody started): two ferrets
 * ABOVE the asked one. `ada` is read (figures), `bea`'s figures are not shown to this device.
 */
export const abovePack = (): PackTable => ({
  ...mockupPack(),
  self: { ...MARA, parent: 'f-bea' },
  ancestors: [
    {
      id: 'f-ada',
      name: 'ada',
      above: 2,
      model: 'claude-opus-5-5',
      state: 'waiting',
      ferretState: 'idle',
      spend: spend(2.1, 12, 90, 5, 3.2),
      context: { percent: 40, basis: 'now' },
    },
    {
      id: 'f-bea',
      name: 'bea',
      parent: 'f-ada',
      above: 1,
      model: 'claude-sonnet-5-5',
      state: 'running',
      ferretState: 'working',
      spendWhy: 'Not shown to this device.',
      spendHidden: true,
      contextWhy: 'Not read.',
    },
  ],
});
