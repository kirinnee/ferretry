/**
 * Step 9 — the update, in the middle of a turn. A machine on the build BEFORE has a ferret that is working (a long command is
 * running) with one message waiting in its queue. The machine is updated the way the standalone updater does it (the program files
 * replaced by rename, the daemon ended and started again) and the ferret's tools are used after it, again 45 s later, and
 * one more message is said. After the update: the Ferretry tools answer (they are not refused, not gone), the long command ended,
 * and each message arrived exactly once.
 * Fault it would have caught: after 5de75ef1ea -> e3756e9fd3 a running ferret's tools were refused ("Asks … differs between fy and the daemon").
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  type Facts,
  type StepDef,
  answered,
  lastSeen,
  pointerCount,
  send,
  sleep,
  startFerret,
  waitFor,
} from '../ctx.ts';

const CALLS = 'CALL: terminal_list {}\nCALL: browser_list {}\nRUN: fy status --subtree; echo "fy-rc=$?"';

export const s9: StepDef = {
  id: '9',
  name: 'Update in the middle of a turn: tools and queue',
  startsOn: 'before',
  cannot: ctx =>
    ctx.buildBefore === undefined ? 'no build before was given (--before <compiled build folder>)' : undefined,
  async run(ctx): Promise<Facts> {
    const lead = await startFerret(ctx, {
      name: 'UpdateMidTurn',
      prompt: `CALL: terminal_list {}\nRUN: sleep 40; touch SLEPT-9\n${CALLS}`,
    });
    const id = lead.id;
    // the long command is running when the model has asked for it and a few seconds went by
    const working =
      id !== '' &&
      (await waitFor('sleep running', () => ctx.model.of(id).some(s => s.asked.includes('sleep 40')), 90_000, 200));
    await sleep(4000);
    const queued = send(ctx, id, `MSG-NINE-QUEUED words\n${CALLS}`);
    await sleep(1500);
    const swapStart = Date.now();
    const stopped = await ctx.world.stopDaemon();
    ctx.world.installBuild(ctx.buildAfter);
    const up = await ctx.world.startDaemon('after');
    const swapDone = Date.now();
    ctx.log(`updated in ${String(swapDone - swapStart)} ms (daemon ${up.ready ? 'ready' : 'NOT READY'})`);
    const queuedAnswered = await waitFor('queued answered', () => answered(ctx, id, 2), 180_000, 400);
    const firstPhaseDone = Date.now();
    // 45 s later: the same tools, and one more message
    await sleep(45_000);
    const late = send(ctx, id, `MSG-NINE-LATE words\n${CALLS}`);
    const lateAnswered = await waitFor('late answered', () => answered(ctx, id, 3), 120_000, 400);
    const after = ctx.model.of(id).filter(s => s.at > swapDone);
    const offered = after.map(s => s.tools.some(t => t.endsWith('terminal_list')));
    return {
      started: lead.status < 300 && id !== '',
      workingBeforeUpdate: working,
      queuedSend: queued,
      lateSend: late,
      daemonStopped: stopped,
      daemonReadyAfter: up.ready,
      updateMs: swapDone - swapStart,
      queuedAnswered,
      lateAnswered,
      secondsBetween: Math.round((Date.now() - firstPhaseDone) / 1000),
      queuedTyped: pointerCount(ctx, id, 2),
      lateTyped: pointerCount(ctx, id, 3),
      firstTyped: pointerCount(ctx, id, 1),
      // the long command leaves a file when it is done: whatever the program says about it, the file says if the update let it end
      sleepEnded: existsSync(join(ctx.world.project, 'SLEPT-9')),
      requestsAfterUpdate: after.length,
      toolsOfferedAfterUpdate: offered,
      // every tool answer the model got after the update, in order (names only where they are in the text)
      resultsAfterUpdate: after.map(s => (s.results.at(-1)?.text ?? '').replace(/\s+/gu, ' ').trim().slice(0, 260)),
      conversationKept: (lastSeen(ctx, id)?.userTexts.length ?? 0) >= 3,
    };
  },
};
