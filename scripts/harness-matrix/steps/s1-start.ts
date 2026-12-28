/**
 * Step 1 — starting a ferret, twice over, the way the app's Start button does (the same `POST /v1/ferrets`):
 *   a. a start that FAILS (a folder that does not exist) says why and leaves nothing running;
 *   b. the same Start pressed again, now with a good folder, is NOT refused for the first press, starts the ferret, and the program
 *      is told the first task and answers;
 *   c. a plain start on its own, to see the program launch at all (Codex refused to start with "Hooks need review" on 21c52784ee).
 * Each task carries its own nonce; an answer counts only when the program's own transcript holds it.
 * The click itself in a browser is step 1c (`s1-click.ts`).
 */
import { join } from 'node:path';
import {
  type Facts,
  type StepDef,
  answeredNonce,
  newNonce,
  startFerret,
  typedNonce,
  waitFor,
  waitSaid,
} from '../ctx.ts';
import { listFerrets } from '../ctx.ts';

export const s1: StepDef = {
  id: '1',
  name: 'Start, a failed start pressed again',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const before = new Set((await listFerrets(ctx)).map(f => f.id));
    const bad = await startFerret(ctx, {
      name: 'FailedStart',
      prompt: `${newNonce()} hi`,
      folder: join(ctx.world.project, 'no', 'such', 'folder'),
    });
    const afterBad = (await listFerrets(ctx)).filter(f => !before.has(f.id));
    const againNonce = newNonce();
    const again = await startFerret(ctx, { name: 'FailedStart', prompt: `${againNonce} hi` });
    const againAnswered =
      again.id !== '' &&
      (await waitFor('second press answered', () => answeredNonce(ctx, again.id, againNonce), 90_000, 250));
    const plainNonce = newNonce();
    const plain = await startFerret(ctx, { name: 'PlainStart', prompt: `${plainNonce} hi` });
    const plainAnswered =
      plain.id !== '' && (await waitFor('plain answered', () => answeredNonce(ctx, plain.id, plainNonce), 90_000, 250));
    const said = await waitSaid(ctx, [againNonce, plainNonce]);
    const log = ctx.world.daemonLog();
    return {
      failedStatus: bad.status,
      failedId: bad.id,
      failedText: bad.text,
      // what the failed press left behind: a ferret that exists although the start was refused
      leftByFailed: afterBad.map(f => `${f.name}:${f.state}`),
      againStatus: again.status,
      againText: again.text,
      againStarted: again.id !== '',
      againAnswered,
      againTyped: again.id === '' ? 0 : typedNonce(ctx, again.id, againNonce),
      againSaid: said.has(againNonce),
      plainStatus: plain.status,
      plainText: plain.text,
      plainAnswered,
      plainTyped: plain.id === '' ? 0 : typedNonce(ctx, plain.id, plainNonce),
      plainSaid: said.has(plainNonce),
      hooksNeedReview: /hooks need review/iu.test(log) || /hooks need review/iu.test(again.text + plain.text),
      program: ctx.program.harness,
    };
  },
};
