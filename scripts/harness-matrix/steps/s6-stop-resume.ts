/**
 * Step 6 — stop and resume. A ferret answers, is REALLY stopped (the daemon says `stopped`, not "not running yet"), is resumed with
 * one more message: the conversation goes on (the first task is still in it, once), the new message is typed once and answered after
 * the resume, and both answers stand in the program's own transcript.
 */
import {
  type Facts,
  type StepDef,
  answeredAt,
  answeredNonce,
  knownStateOf,
  lastSeen,
  newNonce,
  startFerret,
  typedNonce,
  waitFor,
  waitSaid,
} from '../ctx.ts';

export const s6: StepDef = {
  id: '6',
  name: 'Stop and resume',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const first = newNonce();
    const second = newNonce();
    const s = await startFerret(ctx, { name: 'StopResume', prompt: `${first}\nRUN: echo SIX-BEFORE-STOP` });
    const firstAnswered =
      s.id !== '' && (await waitFor('first answer', () => answeredNonce(ctx, s.id, first), 90_000, 250));
    const stop = await ctx.world.api('POST', `/v1/ferrets/${s.id}/stop`, {});
    const stopped = await waitFor('stopped', async () => (await knownStateOf(ctx, s.id)) === 'stopped', 30_000, 300);
    const stateAfterStop = await knownStateOf(ctx, s.id);
    const requestsBefore = ctx.model.of(s.id).length;
    const resumedAt = Date.now();
    const resume = await ctx.world.api('POST', `/v1/ferrets/${s.id}/resume`, { message: `${second} words` });
    const secondAnswered = await waitFor('second answer', () => answeredNonce(ctx, s.id, second), 90_000, 250);
    const said = await waitSaid(ctx, [first, second]);
    const last = lastSeen(ctx, s.id);
    // the conversation the program holds after the resume still has the first task AND the second message, each as its own user text
    // (the first task is a pointer to its file: its nonce is counted through the file it points at, as `typed` does)
    const keptFirst = last === undefined ? 0 : (last.typed[first] ?? 0);
    const keptSecond = last === undefined ? 0 : (last.typed[second] ?? 0);
    return {
      started: s.status < 300 && s.id !== '',
      firstAnswered,
      stopStatus: stop.status,
      stopped,
      stateAfterStop,
      resumeStatus: resume.status,
      resumeSaid: resume.status < 300 ? '' : resume.text.slice(0, 200),
      secondAnswered,
      secondAfterResume: secondAnswered && answeredAt(ctx, s.id, second) > resumedAt,
      firstSaid: said.has(first),
      secondSaid: said.has(second),
      firstTypedAfterResume: typedNonce(ctx, s.id, first),
      secondTyped: typedNonce(ctx, s.id, second),
      requestsAfterResume: ctx.model.of(s.id).length - requestsBefore,
      historyKept: keptFirst === 1 && keptSecond === 1,
    };
  },
};
