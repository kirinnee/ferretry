/**
 * Step 6 — stop and resume. A ferret answers, is stopped, is resumed with one more message: the conversation goes on (the first
 * task is still in it, once), the new message is typed once and answered.
 */
import { type Facts, type StepDef, answered, lastSeen, pointerCount, startFerret, stateOf, waitFor } from '../ctx.ts';

export const s6: StepDef = {
  id: '6',
  name: 'Stop and resume',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const s = await startFerret(ctx, { name: 'StopResume', prompt: 'RUN: echo SIX-BEFORE-STOP' });
    const firstAnswered = s.id !== '' && (await waitFor('first answer', () => answered(ctx, s.id, 1), 90_000, 250));
    const stop = await ctx.world.api('POST', `/v1/ferrets/${s.id}/stop`, {});
    const stopped = await waitFor('stopped', async () => (await stateOf(ctx, s.id)) !== 'running', 30_000, 300);
    const stateAfterStop = await stateOf(ctx, s.id);
    const requestsBefore = ctx.model.of(s.id).length;
    const resume = await ctx.world.api('POST', `/v1/ferrets/${s.id}/resume`, { message: 'MSG-SIX-AFTER-RESUME words' });
    const secondAnswered = await waitFor('second answer', () => answered(ctx, s.id, 2), 90_000, 250);
    const last = lastSeen(ctx, s.id);
    return {
      started: s.status < 300 && s.id !== '',
      firstAnswered,
      stopStatus: stop.status,
      stopped,
      stateAfterStop,
      resumeStatus: resume.status,
      resumeSaid: resume.status < 300 ? '' : resume.text.slice(0, 200),
      secondAnswered,
      firstTypedAfterResume: pointerCount(ctx, s.id, 1),
      secondTyped: pointerCount(ctx, s.id, 2),
      requestsAfterResume: ctx.model.of(s.id).length - requestsBefore,
      historyKept: (last?.userTexts.length ?? 0) >= 2,
    };
  },
};
