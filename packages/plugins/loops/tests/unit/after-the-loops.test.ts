/**
 * The ferrets of ended loops are crossed off (`after-the-loops.ts`). The Board counts the places of loops by the rows that are not, and a list
 * that only grows would one day make it read "I do not know how many are free". The rows of a loop that goes on are its own.
 */
import { describe, expect, test } from 'bun:test';
import { HEAD_A } from '../support/rounds-facts.ts';
import { type Rig, openRound, rig, seat, toReviewing } from '../support/rounds-rig.ts';

const left = async (r: Rig): Promise<string[]> => (await r.rounds.unendedRoles()).map(role => role.ferret).sort();

describe('who is crossed off', () => {
  test('everybody of an ended loop, once it really ended, and nobody while the loop goes on', async () => {
    const r = await rig();
    const reviewer = await toReviewing(r, HEAD_A);
    await r.look();
    // The builder has ended already, but its loop still asks for it.
    expect(await left(r)).toHaveLength(2);
    r.fakes.beforeStop = async () => {
      throw new Error('the terminal is away');
    };
    await r.end();
    await r.look();
    expect(await left(r)).toEqual([reviewer]);
    r.fakes.beforeStop = async () => {};
    await r.look();
    expect(await left(r)).toEqual([]);
  });

  test('the ferrets of the run before, when the task runs again, and none of the new one', async () => {
    const r = await rig();
    await openRound(r);
    const old = await seat(r, 'builder', 'builder');
    await r.end();
    expect(await r.start('again')).toBe(true);
    await openRound(r, 2);
    const mine = await seat(r, 'builder', 'builder');
    expect(await left(r)).toEqual([old, mine].sort());
    await r.look();
    expect(await left(r)).toEqual([mine]);
  });

  test('not one whose record is only not loaded yet, and one that is gone for good', async () => {
    const r = await rig();
    await openRound(r);
    const builder = await seat(r, 'builder', 'builder');
    await r.end();
    r.fakes.standings.delete(builder);
    r.fakes.rosterComplete = false;
    await r.look();
    expect(await left(r)).toEqual([builder]);
    r.fakes.rosterComplete = true;
    await r.look();
    expect(await left(r)).toEqual([]);
  });

  test('a later one too when more than fifty before it live again, and fifty at a time', async () => {
    const r = await rig();
    await openRound(r);
    const alive: string[] = [];
    for (let index = 0; index < 52; index += 1) alive.push(await seat(r, `reviewer-${String(index)}`, 'reviewer'));
    r.fakes.advance(1);
    const last = await seat(r, 'builder', 'builder');
    r.fakes.end(last);
    r.fakes.beforeStop = async () => {
      throw new Error('somebody works with it again');
    };
    await r.end();
    await r.look();
    expect(await left(r)).toEqual([...alive].sort());

    for (const ferret of alive) r.fakes.end(ferret);
    await r.look();
    expect(await left(r)).toHaveLength(2);
    await r.look();
    expect(await left(r)).toEqual([]);
  });

  test('one that cannot be read is said and holds up nobody else', async () => {
    const r = await rig();
    await openRound(r);
    const builder = await seat(r, 'builder', 'builder');
    const other = await seat(r, 'reviewer-0', 'reviewer');
    await r.end();
    const { standing } = r.fakes.ferrets;
    r.fakes.ferrets.standing = async ferret => {
      if (ferret === builder) throw new Error('its record is damaged');
      return await standing(ferret);
    };
    await r.look();
    expect(await left(r)).toEqual([builder]);
    expect(r.fakes.warnings.filter(each => each.includes('could not be crossed off'))).toHaveLength(1);
    expect(other).not.toBe(builder);
  });
});
