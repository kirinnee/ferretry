import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { CASES, type ProofCase } from './cases.ts';
import { registryProblems, type ScenarioFile, SITE_CASE_COUNTS } from './registry-check.ts';

/**
 * The proof suite's ledger (site-warden `proof.mdx`): every stuck case on the site has an entry, an entry marked
 * `scenario` has its scenario file (one per case, named after it), and no scenario file exists for an id the registry
 * does not know. `pending` is allowed: the suite grows with every slice.
 */

const SCENARIOS = join(import.meta.dir, 'scenarios');
const SUFFIX = '.test.ts';

const onDisk = (): readonly ScenarioFile[] =>
  readdirSync(SCENARIOS)
    .filter(name => name.endsWith(SUFFIX))
    .map(name => ({
      id: name.slice(0, -SUFFIX.length),
      assertsOwnerHeard: /\bexpectOwnerHeard\(/u.test(readFileSync(join(SCENARIOS, name), 'utf8')),
    }));

const entry = (id: string, over: Partial<ProofCase> = {}): ProofCase =>
  ({ id, group: 'screens', title: 't', test: 's', status: 'pending', slice: 'slice 1', ...over }) as ProofCase;

/** Every real id, as pending entries: the baseline a broken registry is cut from. */
const everyCase = (): ProofCase[] => CASES.map(real => ({ ...real }));

describe('the proof suite registry', () => {
  it('should list every case of the site, and agree with the scenario files on disk', () => {
    should(registryProblems(CASES, onDisk())).eql([]);
  });

  it('should hold the 126 cases of the site', () => {
    should(CASES).have.length(126);
    should(Object.values(SITE_CASE_COUNTS).reduce((sum, count) => sum + count, 0)).equal(126);
  });

  it('should fail when a site case has no entry', () => {
    const missing = everyCase().filter(candidate => candidate.id !== 'limits-3');
    should(registryProblems(missing, onDisk())).eql(['limits-3: a site case with no entry']);
  });

  it('should fail when an entry marked scenario has no scenario file', () => {
    const lying = everyCase().map(candidate =>
      candidate.id === 'screens-1' ? ({ ...candidate, status: 'scenario' } as ProofCase) : candidate,
    );
    should(registryProblems(lying, onDisk())).eql([
      'screens-1: marked scenario, but scenarios/screens-1.test.ts does not exist',
    ]);
  });

  it('should fail when a scenario file is for an id the registry does not know', () => {
    const files = [...onDisk(), { id: 'screens-99', assertsOwnerHeard: true }];
    should(registryProblems(CASES, files)).eql(['screens-99: a scenario file for an unknown case id']);
  });

  it('should fail when a scenario file exists for a case the registry still calls pending or none', () => {
    const files = [...onDisk(), { id: 'screens-1', assertsOwnerHeard: true }, { id: 'ci-6', assertsOwnerHeard: true }];
    should(registryProblems(CASES, files)).eql([
      'screens-1: a scenario file, but the registry says pending',
      'ci-6: a scenario file, but the registry says none',
    ]);
  });

  it('should fail when a scenario never asserts who the owner heard', () => {
    const files = onDisk().map((file, index) => (index === 0 ? { ...file, assertsOwnerHeard: false } : file));
    should(registryProblems(CASES, files)).eql([
      `${files[0]?.id ?? ''}: the scenario never asserts who the owner heard`,
    ]);
  });

  it('should fail on an entry listed twice, an entry the site does not have, and a pending entry with no slice', () => {
    const broken = [
      ...everyCase(),
      entry('screens-1'),
      entry('screens-99'),
      entry('screens-100', { status: 'pending', slice: ' ' } as Partial<ProofCase>),
    ];
    should(registryProblems(broken, onDisk())).eql([
      'screens-1: listed twice',
      'screens-99: an entry for a case the site does not have',
      'screens-100: an entry for a case the site does not have',
      'screens-100: pending, but names no slice',
    ]);
  });
});
