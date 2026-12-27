import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AgyRig,
  heldAgents,
  inChat,
  runFiles,
  say,
  startAgyRig,
  startFerret,
  stateOf,
  waitFor,
} from '../support/stand-in-agy.ts';
import { stopInsideText } from '../support/stop-inside-text.ts';

setDefaultTimeout(120_000);

/**
 * A STOP INSIDE A LONG TEXT (SIT). The stand-in agent writes a count of 300 numbered lines, one chunk each, a few milliseconds
 * apart; the watcher (the very file the real try uses) sees the held output file reach line 40 and stops the daemon at that moment.
 * The agent is still the one agent, and after the daemon is back every line stands in the chat exactly once. Made-up words only.
 */
let rig: AgyRig;
const LINES = 300;

beforeAll(async () => {
  rig = await startAgyRig();
});
afterAll(async () => {
  await rig?.stop();
});

const heldOutput = async (): Promise<string> => {
  let text = '';
  for await (const file of new Bun.Glob('state/terminals/held-pipes/*/*/out.jsonl').scan({ cwd: rig.daemon.home }))
    text += await readFile(path.join(rig.daemon.home, file), 'utf8').catch(() => '');
  return text;
};

describe('an Antigravity ferret whose daemon is stopped INSIDE a long text (SIT)', () => {
  it('goes on with its count: 300 lines, each once, one agent, one run file', async () => {
    const lines = Array.from({ length: LINES }, (_, index) => [
      say(`${index + 1}. Made-up line number ${index + 1}.\n`),
      { wait: 40 },
    ]);
    await rig.script([[...lines.flat(), { end: 'end_turn' }]]);
    const agents = await heldAgents(rig);
    const files = (await runFiles(rig)).length;
    const id = await startFerret(rig, 'Count to three hundred.');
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
    let restarted: Promise<unknown> | undefined;
    const result = await stopInsideText({
      read: heldOutput,
      stop: () => {
        restarted = rig.daemon.restart(undefined, { signal: 'SIGTERM' });
      },
      min: 40,
      max: 250,
      everyMs: 10,
      deadlineMs: 60_000,
    });
    // The stop fell INSIDE the text: after line 40 and well before the end.
    expect(result.kind).toBe('stopped');
    expect(result.line).toBeGreaterThanOrEqual(40);
    expect(result.line).toBeLessThan(250);
    await restarted;
    expect(await heldAgents(rig)).toBe(agents + 1);
    await waitFor(
      rig,
      'the ferret is idle again',
      () => stateOf(rig, id),
      state => state === 'idle',
    );
    for (const n of [1, 40, 41, 150, 299, 300])
      expect(await inChat(rig, `Made-up line number ${n}\\.`), `line ${n}`).toBe(1);
    expect(await heldAgents(rig)).toBe(agents + 1);
  });
});
