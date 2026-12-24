/**
 * ROUND_WAITS, section B, MOUNTED: the start line of the real Ferrets daemon with the real Loops money service as its door
 * (`support/line-mounted.ts`). One test per row: TOLD (the line words, once), WAKES (nothing starts without the fact; with it, soon),
 * and the END where the row has one (a second test). The row `loops-off` is not here: Loops cannot be switched off inside a mounted
 * host; its proof is the one-time throwaway of the section's author.
 */
import { expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { mountedLine, type MountedLine } from '../support/line-mounted.ts';

const MONEY = /waiting for the money check of its task/u;
const MEMORY = /waiting for memory/u;
const MIN = 60_000;

/** A builder the Usage reading of which is known, then a helper that waits in the line (the machine holds). */
async function helperInLine(w: MountedLine): Promise<{ builder: FerretId; helper: FerretId }> {
  w.open();
  const builder = await w.startHelper();
  w.read(builder, 1);
  w.hold();
  const helper = await w.startHelper();
  expect(await w.waits(helper)).toBe(true);
  return { builder, helper };
}

test('line-unknown: told and wakes: the builder\u2019s figure is not read yet, then it is', async () => {
  const w = await mountedLine();
  try {
    const { builder, helper } = await helperInLine(w);
    w.unread(builder);
    w.open();
    await w.looksFor(5);
    expect(await w.words(helper)).toMatch(MONEY);
    await w.looksFor(20);
    expect(await w.words(helper)).toMatch(MONEY);
    expect(w.runner.starts).toBe(2);
    w.read(builder, 1);
    await w.looksFor(1);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(3);
  } finally {
    await w.close();
  }
});

test('line-unknown: end: a figure never read stops the run after five minutes; the helper never launches', async () => {
  const w = await mountedLine();
  try {
    const { builder, helper } = await helperInLine(w);
    w.unread(builder);
    w.open();
    await w.looksFor((4 * MIN + 30_000) / 5_000);
    expect(await w.waits(helper)).toBe(true);
    await w.looksFor((2 * MIN) / 5_000);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(2);
  } finally {
    await w.close();
  }
});

test('line-reserve: told and wakes: only the reserves of live ferrets fill the limit, until some end', async () => {
  const w = await mountedLine({ projectDayUsd: 2 });
  try {
    w.open();
    const members: FerretId[] = [];
    for (let i = 0; i < 8; i += 1) {
      const member = await w.startHelper();
      w.read(member, 0.01);
      members.push(member);
    }
    w.hold();
    const helper = await w.startHelper();
    expect(await w.waits(helper)).toBe(true);
    for (const member of members) w.read(member, 0.12);
    w.open();
    await w.looksFor(5);
    expect(await w.words(helper)).toMatch(MONEY);
    await w.looksFor(20);
    expect(await w.words(helper)).toMatch(MONEY);
    expect(w.runner.starts).toBe(9);
    for (const member of members.slice(0, 4)) await w.stopFerret(member);
    await w.looksFor(4);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(10);
  } finally {
    await w.close();
  }
});

test('line-reserve: end: its own lead ends: the helper is cancelled fifteen seconds after the look that sees it', async () => {
  const w = await mountedLine({ projectDayUsd: 2 });
  try {
    w.open();
    const members: FerretId[] = [];
    for (let i = 0; i < 8; i += 1) {
      const member = await w.startHelper();
      w.read(member, 0.01);
      members.push(member);
    }
    w.hold();
    const helper = await w.startHelper();
    for (const member of members) w.read(member, 0.12);
    w.open();
    await w.looksFor(3);
    await w.stopFerret(w.lead);
    await w.looksFor(3);
    expect((await w.port.get(helper))?.state).toBe('starting');
    await w.looksFor(2);
    expect((await w.port.get(helper))?.state).toBe('stopped');
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(9);
  } finally {
    await w.close();
  }
});

test('board-unread (W-3): told and wakes: the Board gives no facts, then does', async () => {
  const w = await mountedLine();
  try {
    const { helper } = await helperInLine(w);
    w.boardOff();
    w.open();
    await w.looksFor(5);
    expect(await w.words(helper)).toMatch(MONEY);
    await w.looksFor(20);
    expect(await w.words(helper)).toMatch(MONEY);
    expect(w.runner.starts).toBe(2);
    w.boardOn();
    await w.looksFor(1);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(3);
  } finally {
    await w.close();
  }
});

test('board-unread (W-3): end: the Board never comes back: the helper is out after five minutes and never launches', async () => {
  const w = await mountedLine();
  try {
    const { helper } = await helperInLine(w);
    w.boardOff();
    w.open();
    await w.looksFor((4 * MIN + 30_000) / 5_000);
    expect(await w.waits(helper)).toBe(true);
    await w.looksFor((2 * MIN) / 5_000);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(2);
  } finally {
    await w.close();
  }
});

test('line-machine-again (g5): the computer holds again: the words change back, and it starts when both are gone', async () => {
  const w = await mountedLine();
  try {
    const { builder, helper } = await helperInLine(w);
    w.unread(builder);
    w.open();
    await w.looksFor(3);
    expect(await w.words(helper)).toMatch(MONEY);
    w.hold();
    await w.looksFor(1);
    expect(await w.words(helper)).toMatch(MEMORY);
    await w.looksFor(20);
    expect(await w.words(helper)).toMatch(MEMORY);
    w.read(builder, 1);
    await w.looksFor(5);
    expect(w.runner.starts).toBe(2);
    w.open();
    await w.looksFor(1);
    expect(await w.waits(helper)).toBe(false);
    expect(w.runner.starts).toBe(3);
  } finally {
    await w.close();
  }
});

test('not a wait: not even one reserve fits: settled at its turn, never launched', async () => {
  const w = await mountedLine({ projectDayUsd: 1 });
  try {
    w.open();
    const builder = await w.startHelper();
    w.read(builder, 0.01);
    w.hold();
    const helper = await w.startHelper();
    expect(await w.waits(helper)).toBe(true);
    w.read(builder, 0.95);
    w.open();
    await w.looksFor(4);
    expect(await w.waits(helper)).toBe(false);
    expect((await w.port.get(helper))?.state).toBe('stopped');
    expect(w.runner.starts).toBe(2);
  } finally {
    await w.close();
  }
});
