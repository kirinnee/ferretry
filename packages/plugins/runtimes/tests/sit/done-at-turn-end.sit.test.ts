/**
 * THE WHOLE WAY of "a done is carried out when the turn is over" for a CODEX ferret: the REAL daemon, the REAL `fy`, the REAL pinned Codex with a scripted model.
 * The rows: `support/done-rows.ts`.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout } from 'bun:test';
import { doneRows, doneRowsOfAWriter } from '../support/done-rows.ts';
import { OverWorld, ScriptedModel } from '../support/over-world.ts';
import { type ScriptedHarness, scriptedCodex, skipCodex } from '../support/scripted-harness.ts';

setDefaultTimeout(240_000);

const model = new ScriptedModel();
let harness: ScriptedHarness | undefined;
let world: OverWorld | undefined;
const rows = () => ({ world: world as OverWorld });

beforeAll(async () => {
  if (skipCodex) return;
  harness = scriptedCodex(model);
  world = await OverWorld.start('codex', model, harness.options);
});

afterAll(async () => {
  await world?.daemon.stop();
  await harness?.stop();
});

describe('a done of a Codex ferret, the whole way (SIT)', () => {
  doneRows(rows, skipCodex);
  doneRowsOfAWriter(rows, skipCodex);
});
