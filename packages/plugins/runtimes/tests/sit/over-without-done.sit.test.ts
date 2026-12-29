/**
 * THE WHOLE WAY of "a helper's turn ended without done" for a CODEX helper: the REAL daemon (its own wiring, state store, hooks, pane
 * and transcript reads, route), the REAL `fy` (`fy wait`, `fy send`, `fy signal done`) and the REAL pinned Codex with a scripted
 * model. The units test every part with doubles; the faults found so far lived BETWEEN parts. The rows: `support/over-rows.ts`; what a Codex
 * helper has in the background has a test with the real Codex of its own (`codex/tests/sit/background-work.test.ts`).
 */
import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { overRows } from '../support/over-rows.ts';
import { eventually, OverWorld, ScriptedModel } from '../support/over-world.ts';
import { type ScriptedHarness, scriptedCodex, skipCodex } from '../support/scripted-harness.ts';

setDefaultTimeout(900_000);

const model = new ScriptedModel();
let codex: ScriptedHarness | undefined;
let world: OverWorld | undefined;
let lead = '';

beforeAll(async () => {
  if (skipCodex) return;
  codex = scriptedCodex(model);
  world = await OverWorld.start('codex', model, codex.options);
  lead = await world.ferret('LEAD', 'hello');
  await eventually(
    'the lead answered',
    () => model.kindsOf('LEAD').length >= 1,
    () => model.story(),
  );
});

afterAll(async () => {
  await world?.daemon.stop();
  await codex?.stop();
});

describe('a Codex helper whose turn ended without done, the whole way (SIT)', () => {
  overRows(() => ({ world: world as OverWorld, lead }), skipCodex);
});
