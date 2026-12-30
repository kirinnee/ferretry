/**
 * THE WHOLE WAY of "a done is carried out when the turn is over" for a CLAUDE ferret: the REAL daemon, the REAL `fy` and the hook commands the daemon hands Claude, run by a stand-in `claude`.
 * The rows: `support/done-rows.ts`.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { doneRowOfTheDaemon, doneRows } from '../support/done-rows.ts';
import { OverWorld, ScriptedModel } from '../support/over-world.ts';
import { type ScriptedHarness, scriptedClaude } from '../support/scripted-harness.ts';

setDefaultTimeout(240_000);

const model = new ScriptedModel();
let harness: ScriptedHarness | undefined;
let world: OverWorld | undefined;
const rows = () => ({ world: world as OverWorld });

beforeAll(async () => {
  harness = scriptedClaude(model);
  world = await OverWorld.start('claude-code', model, harness.options);
});

afterAll(async () => {
  await world?.daemon.stop();
  await harness?.stop();
});

describe('a done of a Claude ferret, the whole way (SIT)', () => {
  doneRows(rows);
  doneRowOfTheDaemon(rows);
});
