/**
 * Step 1 — starting a ferret, twice over, the way the app's Start button does (the same `POST /v1/ferrets`):
 *   a. a start that FAILS (a folder that does not exist) says why and leaves nothing running;
 *   b. the same Start pressed again, now with a good folder, is NOT refused for the first press, starts the ferret, and the program
 *      is told the first task and answers;
 *   c. a plain start on its own, to see the program launch at all (Codex refused to start with "Hooks need review" on 21c52784ee).
 * What this does NOT yet cover: the click itself in a browser (the page, the button, the signed app): "not run, because" in the table.
 */
import { join } from 'node:path';
import { type Facts, type StepDef, answered, startFerret, stateOf, waitFor } from '../ctx.ts';

export const s1: StepDef = {
  id: '1',
  name: 'Start, a failed start pressed again',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const bad = await startFerret(ctx, {
      name: 'FailedStart',
      prompt: 'hi',
      folder: join(ctx.world.project, 'no', 'such', 'folder'),
    });
    const again = await startFerret(ctx, { name: 'FailedStart', prompt: 'hi' });
    const againAnswered =
      again.id !== '' && (await waitFor('second press answered', () => answered(ctx, again.id, 1), 90_000, 250));
    const againState = again.id === '' ? '' : await stateOf(ctx, again.id);
    const plain = await startFerret(ctx, { name: 'PlainStart', prompt: 'hi' });
    const plainAnswered =
      plain.id !== '' && (await waitFor('plain answered', () => answered(ctx, plain.id, 1), 90_000, 250));
    const log = ctx.world.daemonLog();
    return {
      failedStatus: bad.status,
      failedId: bad.id,
      failedText: bad.text,
      againStatus: again.status,
      againText: again.text,
      againStarted: again.id !== '',
      againAnswered,
      againState,
      plainStatus: plain.status,
      plainText: plain.text,
      plainAnswered,
      hooksNeedReview: /hooks need review/iu.test(log) || /hooks need review/iu.test(again.text + plain.text),
      program: ctx.program.harness,
    };
  },
};
