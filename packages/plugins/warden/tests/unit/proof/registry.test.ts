import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { CASES, type ProofCase } from './cases.ts';
import { collectScenarios } from './proof-kit.ts';
import { registryProblems, type ScenarioFile, SITE_CASE_COUNTS } from './registry-check.ts';

/**
 * The proof suite's ledger (site-warden `proof.mdx`): every stuck case on the site has an entry, an entry marked
 * `scenario` has its scenario file (one per case, named after it), and no scenario file exists for an id the registry
 * does not know. `pending` is allowed: the suite grows with every slice.
 *
 * Each scenario file is IMPORTED here in collecting mode (`proof-kit.ts`), so what it declares is what it does, not what
 * its text says: an empty file, a bare `it`, or a test not written with `proofTest` (the wrapper that fails a test ending
 * without `expectOwnerHeard`) is a problem.
 *
 * The self-tests below are cut from {@link baseline}, which does not depend on which cases are scenarios today, so a
 * slice that adds a scenario and flips its entry cannot break them.
 */

const SCENARIOS = join(import.meta.dir, 'scenarios');
const SUFFIX = '.test.ts';

/** One file at a time: collecting mode is one global switch. */
const onDisk = async (): Promise<readonly ScenarioFile[]> => {
  const files: ScenarioFile[] = [];
  for (const name of readdirSync(SCENARIOS).filter(candidate => candidate.endsWith(SUFFIX))) {
    const id = name.slice(0, -SUFFIX.length);
    try {
      // A query keeps this import apart from the one bun's own runner makes of the same file.
      // Its own scenarios folder.
      // scope-deps: self
      const declared = await collectScenarios(async () => await import(`${join(SCENARIOS, name)}?collect`));
      files.push({ id, declared });
    } catch (error) {
      files.push({ id, declared: [], loadError: error instanceof Error ? error.message : String(error) });
    }
  }
  return files;
};

const entry = (id: string, over: Partial<ProofCase> = {}): ProofCase =>
  ({ id, group: 'screens', title: 't', test: 's', status: 'pending', slice: 'slice 1', ...over }) as ProofCase;

/** A scenario file that declares itself properly. */
const wellFormed = (id: string): ScenarioFile => ({ id, declared: [{ id, tests: ['a test'] }] });

/**
 * Every real id, every one `pending` (the `none` ones as they are), and no scenario files: the state of a registry before
 * any slice, whatever the real one holds now.
 */
const baseline = (): ProofCase[] =>
  CASES.map(real =>
    real.status === 'scenario' ? ({ ...real, status: 'pending', slice: 'a slice' } as ProofCase) : { ...real },
  );

/** A real id of each status in the baseline. */
const pendingId = (): string => baseline().find(candidate => candidate.status === 'pending')?.id ?? '';
const noneId = (): string => baseline().find(candidate => candidate.status === 'none')?.id ?? '';

describe('the proof suite registry', () => {
  it('should list every case of the site, and agree with the scenario files on disk', async () => {
    should(registryProblems(CASES, await onDisk())).eql([]);
  });

  it('should hold the 126 cases of the site', () => {
    should(CASES).have.length(126);
    should(Object.values(SITE_CASE_COUNTS).reduce((sum, count) => sum + count, 0)).equal(126);
  });

  it('should accept the baseline, however many scenarios exist now', () => {
    should(registryProblems(baseline(), [])).eql([]);
  });

  it('should fail when a site case has no entry', () => {
    const missing = baseline().filter(candidate => candidate.id !== 'limits-3');
    should(registryProblems(missing, [])).eql(['limits-3: a site case with no entry']);
  });

  it('should fail when an entry marked scenario has no scenario file', () => {
    const id = pendingId();
    const lying = baseline().map(candidate =>
      candidate.id === id ? ({ ...candidate, status: 'scenario' } as ProofCase) : candidate,
    );
    should(registryProblems(lying, [])).eql([`${id}: marked scenario, but scenarios/${id}.test.ts does not exist`]);
  });

  it('should fail when a scenario file is for an id the registry does not know', () => {
    should(registryProblems(baseline(), [wellFormed('screens-99')])).eql([
      'screens-99: a scenario file for an unknown case id',
    ]);
  });

  it('should fail when a scenario file exists for a case the registry still calls pending or none', () => {
    const pending = pendingId();
    const none = noneId();
    should(registryProblems(baseline(), [wellFormed(pending), wellFormed(none)])).eql([
      `${pending}: a scenario file, but the registry says pending`,
      `${none}: a scenario file, but the registry says none`,
    ]);
  });

  it('should accept a scenario file for an entry flipped to scenario', () => {
    const id = pendingId();
    const flipped = baseline().map(candidate =>
      candidate.id === id ? ({ ...candidate, status: 'scenario' } as ProofCase) : candidate,
    );
    should(registryProblems(flipped, [wellFormed(id)])).eql([]);
  });

  it('should fail on an entry listed twice, an entry the site does not have, and a pending entry with no slice', () => {
    const broken = [
      ...baseline(),
      entry('screens-1'),
      entry('screens-99'),
      entry('screens-100', { status: 'pending', slice: ' ' } as Partial<ProofCase>),
    ];
    should(registryProblems(broken, [])).eql([
      'screens-1: listed twice',
      'screens-99: an entry for a case the site does not have',
      'screens-100: an entry for a case the site does not have',
      'screens-100: pending, but names no slice',
    ]);
  });

  describe('what a scenario file must declare', () => {
    const id = 'screens-1';
    const flipped = (): ProofCase[] =>
      baseline().map(candidate =>
        candidate.id === id ? ({ ...candidate, status: 'scenario' } as ProofCase) : candidate,
      );
    const problems = (file: ScenarioFile): readonly string[] => registryProblems(flipped(), [file]);

    it('should fail an empty file, however its entry reads', () => {
      should(problems({ id, declared: [] })).eql([
        `${id}: declares no proofScenario (an empty file, or tests written without the proof kit)`,
      ]);
    });

    it('should fail a scenario with no proofTest in it', () => {
      should(problems({ id, declared: [{ id, tests: [] }] })).eql([
        `${id}: declares no proofTest, so nothing makes it assert who the owner heard`,
      ]);
    });

    it('should fail a file that declares another case, or more than one', () => {
      should(problems({ id, declared: [{ id: 'screens-2', tests: ['t'] }] })).eql([
        `${id}: declares case screens-2, not its own`,
      ]);
      should(
        problems({
          id,
          declared: [
            { id, tests: ['t'] },
            { id, tests: ['t'] },
          ],
        }),
      ).eql([`${id}: declares 2 scenarios, not one`]);
    });

    it('should fail a file that cannot be imported', () => {
      should(problems({ id, declared: [], loadError: 'boom' })).eql([`${id}: could not be loaded (boom)`]);
    });
  });
});
