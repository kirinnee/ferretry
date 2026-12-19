import { describe, it } from 'bun:test';
import { runProofTest } from './owner-sink.ts';

/**
 * How a scenario file is written, and how the registry reads one WITHOUT trusting its text.
 *
 * A scenario file declares itself with `proofScenario(<case id>, <title>, () => { proofTest(...) })`, and every test in
 * it is a `proofTest`, which fails when its body ends without `expectOwnerHeard(...)` (`owner-sink.ts`). The registry
 * test IMPORTS each scenario file in collecting mode ({@link collectScenarios}): nothing registers with bun then, and
 * the file reports the case id it declared and how many proof tests it holds. A file that declares none (an empty file,
 * one using a bare `it`, one whose id is not its name) is a problem the registry names. That is run-time evidence, not
 * a grep.
 */

/** What one scenario file declared when it was imported. */
export interface ScenarioDeclaration {
  readonly id: string;
  readonly tests: string[];
}

let collecting: ScenarioDeclaration[] | undefined;
let current: ScenarioDeclaration | undefined;

/** One scenario file's case: its tests are `proofTest`s. */
export function proofScenario(id: string, title: string, body: () => void): void {
  if (collecting === undefined) {
    describe(`${id}: ${title}`, body);
    return;
  }
  const declaration: ScenarioDeclaration = { id, tests: [] };
  collecting.push(declaration);
  current = declaration;
  try {
    body();
  } finally {
    current = undefined;
  }
}

/** A test that must end by asking who the owner heard. */
export function proofTest(name: string, body: () => Promise<void> | void): void {
  if (collecting === undefined) {
    it(name, async () => await runProofTest(name, body));
    return;
  }
  current?.tests.push(name);
}

/** Runs `load` (an import of one scenario file) in collecting mode and returns every scenario it declared. */
export async function collectScenarios(load: () => Promise<unknown>): Promise<readonly ScenarioDeclaration[]> {
  const found: ScenarioDeclaration[] = [];
  collecting = found;
  try {
    await load();
  } finally {
    collecting = undefined;
  }
  return found;
}
