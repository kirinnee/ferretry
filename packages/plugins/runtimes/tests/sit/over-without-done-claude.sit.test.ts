/**
 * THE WHOLE WAY of "a helper's turn ended without done" for a CLAUDE helper: the REAL daemon (its own wiring, state store, launch,
 * hook reports, pane and transcript reads, route), the REAL `fy` (`fy wait`, `fy send`, `fy signal done`), and the very hook commands
 * the daemon hands Claude, run by a stand-in `claude` around its turns (`support/claude-turns.ts`). No real Claude is on the test
 * servers: what its own `Stop` hook is given is measured by hand on the real program. The rows: `support/over-rows.ts`.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { overRows, overRowsOfTheDaemon } from '../support/over-rows.ts';
import { eventually, OverWorld, ScriptedModel } from '../support/over-world.ts';
import { type ScriptedHarness, scriptedClaude } from '../support/scripted-harness.ts';

setDefaultTimeout(900_000);

const model = new ScriptedModel();
let claude: ScriptedHarness | undefined;
let world: OverWorld | undefined;
let lead = '';

beforeAll(async () => {
  claude = scriptedClaude(model);
  world = await OverWorld.start('claude-code', model, claude.options);
  lead = await world.ferret('LEAD', 'hello');
  await eventually(
    'the lead answered',
    () => model.kindsOf('LEAD').length >= 1,
    () => `${model.story()}\n${world?.daemon.logs().slice(-3000) ?? ''}`,
  );
});

afterAll(async () => {
  await world?.daemon.stop();
  await claude?.stop();
});

describe('a Claude helper whose turn ended without done, the whole way (SIT)', () => {
  overRows(() => ({ world: world as OverWorld, lead }));
  overRowsOfTheDaemon(() => ({ world: world as OverWorld, lead }));
});
