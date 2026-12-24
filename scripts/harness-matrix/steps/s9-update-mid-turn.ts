/**
 * Step 9 — the update, in the middle of a turn. A machine on the build BEFORE has a ferret that is working (a long command is
 * running) with one message waiting in its queue. The machine is updated the way the standalone updater does it (the program files
 * replaced by rename, the daemon ended and started again) TO THE BUILD UNDER TEST, and the ferret's tools are used after it, again
 * 45 s later, and one more message is said. After the update: a NEW daemon (another pid, the program files of the build under test
 * running), each tool the messages asked for (`terminal_list`, `browser_list`, `fy status`) answered once without an error, the long
 * command ended, and each message arrived exactly once and was answered (and stands in the program's own transcript).
 * Fault it would have caught: after 5de75ef1ea -> e3756e9fd3 a running ferret's tools were refused ("Asks … differs between fy and the daemon").
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Facts,
  type StepDef,
  answeredNonce,
  newNonce,
  phaseOf,
  send,
  sleep,
  startFerret,
  waitFor,
  waitSaid,
} from '../ctx.ts';
import { buildFiles, sha256File } from '../world.ts';

const CALLS = 'CALL: terminal_list {}\nCALL: browser_list {}\nRUN: fy status --subtree; echo "fy-rc=$?"';

export const s9: StepDef = {
  id: '9',
  name: 'Update in the middle of a turn: tools and queue',
  startsOn: 'before',
  cannot: ctx =>
    ctx.buildBefore === undefined ? 'no build before was given (--before <compiled build folder>)' : undefined,
  async run(ctx): Promise<Facts> {
    const first = newNonce();
    const queuedNonce = newNonce();
    const lateNonce = newNonce();
    const lead = await startFerret(ctx, {
      name: 'UpdateMidTurn',
      prompt: `${first}\nCALL: terminal_list {}\nRUN: sleep 40; touch SLEPT-9\n${CALLS}`,
    });
    const id = lead.id;
    // the long command is running when the model has asked for it and a few seconds went by
    const working =
      id !== '' &&
      (await waitFor('sleep running', () => ctx.model.of(id).some(s => s.asked.includes('sleep 40')), 90_000, 200));
    await sleep(4000);
    const queued = send(ctx, id, `${queuedNonce} words\n${CALLS}`);
    await sleep(1500);
    const oldPid = ctx.world.pid();
    const oldExe = existsSync(`/proc/${String(oldPid)}/exe`) ? sha256File(`/proc/${String(oldPid)}/exe`) : '';
    const swapStart = Date.now();
    const stopped = await ctx.world.stopDaemon();
    ctx.world.installBuild(ctx.buildAfter);
    const up = await ctx.world.startDaemon('after');
    const swapDone = Date.now();
    ctx.log(`updated in ${String(swapDone - swapStart)} ms (daemon ${up.ready ? 'ready' : 'NOT READY'})`);
    const queuedAnswered = await waitFor('queued answered', () => answeredNonce(ctx, id, queuedNonce), 180_000, 400);
    const firstPhaseDone = Date.now();
    // 45 s later: the same tools, and one more message
    await sleep(45_000);
    const late = send(ctx, id, `${lateNonce} words\n${CALLS}`);
    const lateAnswered = await waitFor('late answered', () => answeredNonce(ctx, id, lateNonce), 120_000, 400);
    const said = await waitSaid(ctx, [first, queuedNonce, lateNonce]);
    const after = ctx.model.of(id).filter(s => s.at > swapDone);
    const wantedExe = sha256File(buildFiles(ctx.buildAfter).fyd ?? '');
    return {
      started: lead.status < 300 && id !== '',
      workingBeforeUpdate: working,
      queuedSend: queued,
      lateSend: late,
      daemonStopped: stopped,
      daemonReadyAfter: up.ready,
      // the new daemon: another process, running the program of the build under test (and the old one ran something else)
      newPid: up.ready && up.pid !== oldPid,
      newExeIsBuildUnderTest: up.exeSha256 !== '' && up.exeSha256 === wantedExe,
      oldExeWasOtherBuild: oldExe !== '' && oldExe !== wantedExe,
      updateMs: swapDone - swapStart,
      queuedAnswered,
      lateAnswered,
      secondsBetween: Math.round((Date.now() - firstPhaseDone) / 1000),
      phases: {
        first: phaseOf(ctx, id, first, said),
        queued: phaseOf(ctx, id, queuedNonce, said),
        late: phaseOf(ctx, id, lateNonce, said),
      },
      // the long command leaves a file when it is done: whatever the program says about it, the file says if the update let it end
      sleepEnded: existsSync(join(ctx.world.project, 'SLEPT-9')),
      requestsAfterUpdate: after.length,
    };
  },
};
