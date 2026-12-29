import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgyRig,
  heldAgents,
  hits,
  inChat,
  runFiles,
  say,
  startAgyRig,
  startFerret,
  stateOf,
  waitFor,
} from '../support/stand-in-agy.ts';

setDefaultTimeout(120_000);

/**
 * AN ANTIGRAVITY AGENT OUTLIVES A RESTART OF FERRETRY (SIT). A real `fyd` on an empty home runs a ferret of the Antigravity harness (the one
 * that says its agent may outlive the daemon) on a stand-in `agy` that speaks ACP, and the daemon is stopped and started again —
 * politely, with SIGKILL, and as a second build — while the agent is answering. The agent's own script decides when it speaks, so a
 * restart lands exactly in the middle of an answer.
 *
 * What it proves: the agent goes on with ITS turn (never ended, never started a second time: one held agent before and after, one run
 * file) and the reply stands in the chat once, whole. Made-up words; ports the system picks only; loopback only.
 */
let rig: AgyRig;

beforeAll(async () => {
  rig = await startAgyRig();
});

afterAll(async () => {
  await rig?.stop();
});

describe.each([
  { tag: 'POLITE', name: 'stopped and started again', how: { signal: 'SIGTERM' as const } },
  { tag: 'KILLED', name: 'killed with SIGKILL and started again', how: { signal: 'SIGKILL' as const } },
])('an Antigravity ferret whose daemon is $name while the agent is answering (SIT)', ({ how, tag }) => {
  it('goes on with its own turn: the reply once and whole, the same one agent, one run file', async () => {
    await rig.script([[say(`ALPHA-${tag}-`), { wait: 6_500 }, say('OMEGA'), { end: 'end_turn' }]]);
    const agents = await heldAgents(rig);
    const files = (await runFiles(rig)).length;
    const id = await startFerret(rig, 'Say a long word.');
    await waitFor(
      rig,
      'the agent is held',
      () => heldAgents(rig),
      count => count === agents + 1,
    );
    await waitFor(
      rig,
      'its run file is there',
      () => runFiles(rig),
      found => found.length === files + 1,
    );
    await Bun.sleep(1_500);
    await rig.daemon.restart(undefined, how);
    // Not ended and not started again: it is still the one agent.
    expect(await heldAgents(rig)).toBe(agents + 1);
    const marker = `ALPHA-${tag}-OMEGA`;
    await waitFor(
      rig,
      'the reply is in the chat',
      () => inChat(rig, marker),
      count => count >= 1,
    );
    await waitFor(
      rig,
      'the ferret is idle again',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    expect(await inChat(rig, marker), JSON.stringify(await hits(rig, marker))).toBe(1);
    expect(await heldAgents(rig)).toBe(agents + 1);
  });
});

describe('an update to a second build while the agent is answering (SIT)', () => {
  it('the agent keeps the program it started with; the new build joins it and nothing is said twice', async () => {
    await rig.script([[say('BUILD-ONE-'), { wait: 7_000 }, say('TWO'), { end: 'end_turn' }]]);
    const agents = await heldAgents(rig);
    const id = await startFerret(rig, 'Say it across builds.');
    await waitFor(
      rig,
      'the agent is held',
      () => heldAgents(rig),
      count => count === agents + 1,
    );
    await Bun.sleep(1_500);
    // A second build: its own folder, a copy of the daemon named `fyd` with its `fy` beside it, on the same home.
    const second = path.join(rig.daemon.root, 'build-two');
    await mkdir(second, { recursive: true });
    await copyFile(process.execPath, path.join(second, 'fyd'));
    await chmod(path.join(second, 'fyd'), 0o755);
    await writeFile(path.join(second, 'fy'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await rig.daemon.restart(undefined, { executable: path.join(second, 'fyd') });
    expect(await heldAgents(rig)).toBe(agents + 1);
    await waitFor(
      rig,
      'the reply is in the chat',
      () => inChat(rig, 'BUILD-ONE-TWO'),
      count => count >= 1,
    );
    await waitFor(
      rig,
      'the ferret is idle again',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    expect(await inChat(rig, 'BUILD-ONE-TWO')).toBe(1);
    expect(await heldAgents(rig)).toBe(agents + 1);
  });
});
