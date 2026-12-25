import { describe, expect, test } from 'bun:test';
import { type OwnerReachView, ownerReachRefusal, PASSED_ON } from '../../../contract/index.ts';

/** What a door answers a ferret that works by itself: with a lead its command, with nobody above Ferretry's own item. */

const WITH_LEAD: OwnerReachView = {
  allowed: false,
  sentence: 'Tell your lead: fy send lead-1 "…"',
  lead: 'lead-1',
  interactiveAbove: true,
};
const ALONE: OwnerReachView = {
  allowed: false,
  sentence: 'You work by yourself, and no ferret above you can pass it on.',
  interactiveAbove: false,
};
const WORDS = { lead: 'I need the owner to take over %terminal:dev.' };

describe('ownerReachRefusal', () => {
  test("lets the owner's own ferret go on, and asks nobody to pass anything on", async () => {
    const passed: string[] = [];
    expect(
      await ownerReachRefusal({ allowed: true }, WORDS, async question => void passed.push(question)),
    ).toBeUndefined();
    expect(passed).toEqual([]);
  });

  test("with a live lead the ferret reads the rule's sentence and the words for its lead, and nothing is passed on", async () => {
    const passed: string[] = [];
    const said = await ownerReachRefusal(WITH_LEAD, WORDS, async question => void passed.push(question));
    expect(said).toBe(`${WITH_LEAD.sentence}\nWhat your lead needs to hear: ${WORDS.lead}`);
    expect(passed).toEqual([]);
  });

  test("with nobody above, the ferret's words become Ferretry's own item once, and the ferret reads that, not a lead it does not have", async () => {
    const passed: string[] = [];
    const said = await ownerReachRefusal(ALONE, WORDS, async question => void passed.push(question));
    expect(said).toBe(PASSED_ON);
    expect(passed).toEqual([WORDS.lead]);
  });

  test('with nobody above and no way to pass it on (or a pass that fails), the ferret reads the sentence alone, never a lead line', async () => {
    expect(await ownerReachRefusal(ALONE, WORDS)).toBe(ALONE.sentence);
    const failing = await ownerReachRefusal(ALONE, WORDS, async () => {
      throw new Error('the agenda is paused');
    });
    expect(failing).toBe(ALONE.sentence);
    expect(failing).not.toContain('lead needs to hear');
  });

  test("Asks' own refusal (a question of its is still waiting) is told to the ferret as it is, and any other failure says nothing of why", async () => {
    const refused = Object.assign(
      new Error('your earlier question is still waiting for the owner: wait for the answer, then ask again'),
      {
        name: 'AskRefusedError',
      },
    );
    const said = await ownerReachRefusal(ALONE, WORDS, async () => {
      throw refused;
    });
    expect(said).toBe(`${ALONE.sentence} ${refused.message}`);
    const other = await ownerReachRefusal(ALONE, WORDS, async () => {
      throw new Error('SQLITE_BUSY at /home/kirin/asks.sqlite');
    });
    expect(other).toBe(ALONE.sentence);
  });

  test("a rule that cannot be read refuses, passes nothing on (nothing says the ferret is not the owner's own), and keeps the lead words", async () => {
    const passed: string[] = [];
    const said = await ownerReachRefusal(undefined, WORDS, async question => void passed.push(question));
    expect(said).toContain('cannot be read');
    expect(said).toContain(WORDS.lead);
    expect(passed).toEqual([]);
  });
});
