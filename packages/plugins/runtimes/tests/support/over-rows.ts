/**
 * The seven whole-way rows of "a helper's turn ended without done", the same for every harness (`over-without-done*.sit.test.ts`).
 * All but the fifth run side by side, each with a helper of its own; the fifth restarts the daemon, so it runs alone, after them.
 * Waiting times are the product's own (a 5 s settling time, a look every 2 to 10 s): nothing is made shorter for the test.
 *
 *   1. a helper answers and says no `done`: ONE question reaches the model, `fy wait` ends with 4 and prints the answer's words,
 *      and the helper still runs.
 *   2. the helper answers the question with `fy signal done`: `fy wait` ends with 0.
 *   3. a background command still runs: no question while it does; then one question.
 *   4. `fy send` after exit 4, a second `fy wait`: one NEW question, and not before the new turn ended.
 *   5. the daemon restarted between the question and its answer: no second question.
 *   6. the helper needs its lead and answers with a question of its own: `fy wait` ends with 4 and prints it, the helper still runs, no
 *      second question, nobody else is told; `fy send` lets it go on.
 *   7. the helper declares a wait that names nothing: `fy wait` ends with 4 and its last words, unasked; and `fy send lead` reaches the
 *      ferret that started it.
 */
import { expect, test } from 'bun:test';
import { BACKGROUND_SECONDS, eventually, NEEDS_LEAD, type OverWorld } from './over-world.ts';

/** Nothing more is asked in this time: twice the 5 s after which an idle helper is asked. */
const QUIET_MS = 10_000;

/** What every harness must do: ask once, hear "done", and ask again after new work. */
export function overRows(world: () => { readonly world: OverWorld; readonly lead: string }, skip = false): void {
  const row = test.concurrent.skipIf(skip);
  row('asks ONCE, and fy wait ends with 4 and the words of the answer; the helper still runs', async () => {
    const { world: w, lead } = world();
    const id = await w.ferret('HELPER-1', 'say hi', lead);
    const ended = await w.fy('wait', id).done(120_000);
    await w.endedWith(4, id, ended);
    expect(ended.err).toContain('of HELPER-1');
    expect(w.model.questionsOf('HELPER-1')).toBe(1);
    // Nothing more is asked of a helper that is left alone.
    await Bun.sleep(QUIET_MS);
    expect(w.model.questionsOf('HELPER-1')).toBe(1);
    expect(await w.isRunning(id)).toBe(true);
  });

  row('is told "done" by the helper itself: fy wait ends with 0', async () => {
    const { world: w, lead } = world();
    w.model.modes.set('HELPER-2', 'done');
    const id = await w.ferret('HELPER-2', 'say hi', lead);
    const ended = await w.fy('wait', id).done(180_000);
    await w.endedWith(0, id, ended);
    expect(w.model.questionsOf('HELPER-2')).toBe(1);
  });

  row('hands the lead the question of a helper that needs an answer, and fy send lets it go on', async () => {
    const { world: w } = world();
    // A lead of its own: one lead may have four helpers, and the other rows use them.
    const lead = await w.ferret('LEAD-6', 'say hi');
    w.model.modes.set('HELPER-6', 'asks');
    const id = await w.ferret('HELPER-6', 'say hi', lead);
    const ended = await w.fy('wait', id).done(120_000);
    await w.endedWith(4, id, ended);
    expect(ended.err).toContain(NEEDS_LEAD);
    await Bun.sleep(QUIET_MS);
    expect(w.model.kindsOf('HELPER-6')).toEqual(['first', 'question']);
    expect(await w.isRunning(id)).toBe(true);
    // Only the wait says it: nothing is typed to the lead.
    expect(w.model.kindsOf('LEAD-6')).toEqual(['first']);
    const sent = await w.fy('send', id, 'GO_ON with green').done(60_000);
    expect(sent.code, `${sent.out}\n${sent.err}`).toBe(0);
    await eventually(
      'the helper went on with the answer',
      () => w.model.kindsOf('HELPER-6').includes('again'),
      () => w.model.story(),
    );
  });

  row(
    'ends the wait of the lead when a helper waits for nothing it named, and fy send lead reaches that lead',
    async () => {
      const { world: w } = world();
      const lead = await w.ferret('LEAD-7', 'say hi');
      w.model.modes.set('HELPER-7', 'waits');
      w.model.modes.set('HELPER-8', 'tells');
      const id = await w.ferret('HELPER-7', 'say hi', lead);
      const ended = await w.fy('wait', id).done(120_000);
      await w.endedWith(4, id, ended);
      expect(ended.err).toContain('of HELPER-7');
      expect(w.model.questionsOf('HELPER-7')).toBe(0);
      expect(await w.isRunning(id)).toBe(true);
      const refused = await w.fy('resume', id, 'green').done(60_000);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain('your words were NOT passed on');
      // Nobody else writes to this lead, and a wait types nothing to it: a second request is the helper's message.
      expect(w.model.kindsOf('LEAD-7')).toEqual(['first']);
      await w.ferret('HELPER-8', 'say hi', lead);
      await eventually(
        'the lead got the words of its helper',
        () => w.model.kindsOf('LEAD-7').length > 1,
        () => w.model.story(),
      );
    },
  );

  row('asks again after fy send, and only once the new turn has ended', async () => {
    const { world: w, lead } = world();
    const id = await w.ferret('HELPER-4', 'say hi', lead);
    const first = await w.fy('wait', id).done(180_000);
    await w.endedWith(4, id, first);
    expect(w.model.kindsOf('HELPER-4')).toEqual(['first', 'question']);
    const sent = await w.fy('send', id, 'GO_ON please').done(60_000);
    expect(sent.code, `${sent.out}\n${sent.err}`).toBe(0);
    const second = await w.fy('wait', id).done(180_000);
    await w.endedWith(4, id, second);
    // The new question comes after the answer to the message, never before.
    expect(w.model.kindsOf('HELPER-4')).toEqual(['first', 'question', 'again', 'question']);
  });
}

/** What does not hang on the harness beyond its word of the background, so one harness proves it: other work of the helper, and a restart. */
export function overRowsOfTheDaemon(world: () => { readonly world: OverWorld; readonly lead: string }): void {
  test.concurrent('waits while a background command runs, then asks once', async () => {
    const { world: w, lead } = world();
    const id = await w.ferret('HELPER-3', 'BG_GO', lead);
    const wait = w.fy('wait', id);
    // The turn's own end: the answer that follows the command's start.
    await eventually(
      'the command started and the turn answered',
      () => w.model.kindsOf('HELPER-3').length >= 2,
      () => w.model.story(),
    );
    await Bun.sleep((BACKGROUND_SECONDS - 5) * 1_000);
    expect(w.model.questionsOf('HELPER-3'), 'a question came while the command was still running').toBe(0);
    const ended = await wait.done(150_000);
    await w.endedWith(4, id, ended);
    expect(w.model.questionsOf('HELPER-3')).toBe(1);
  });

  test('is not asked a second time when the daemon restarts between the question and its answer', async () => {
    const { world: w, lead } = world();
    w.model.modes.set('HELPER-5', 'hold');
    const id = await w.ferret('HELPER-5', 'say hi', lead);
    const early = w.fy('wait', id);
    await eventually(
      'the question reached the model',
      () => w.model.questionsOf('HELPER-5') >= 1,
      () => w.model.story(),
    );
    await w.daemon.restart();
    early.end();
    await early.done(10_000);
    // The answer comes only now, so its turn ends, and is reported, under the new daemon.
    expect(await w.isRunning(id)).toBe(true);
    const wait = w.fy('wait', id);
    w.model.release();
    const ended = await wait.done(240_000);
    await w.endedWith(4, id, ended);
    await Bun.sleep(QUIET_MS);
    expect(w.model.questionsOf('HELPER-5')).toBe(1);
  });
}
