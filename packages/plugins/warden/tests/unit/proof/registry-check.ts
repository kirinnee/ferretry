import { CASE_GROUPS, type CaseGroup, type ProofCase } from './cases.ts';

/**
 * How many "Case N" bands each case page of the Warden design site has. A case added to the site is a count bumped
 * here, and the registry test then fails until `cases.ts` has the entry: the suite cannot quietly fall behind the site.
 */
export const SITE_CASE_COUNTS: Readonly<Record<CaseGroup, number>> = {
  screens: 15,
  limits: 16,
  lifecycle: 15,
  messages: 9,
  people: 14,
  ci: 17,
  machine: 17,
  jobs: 23,
};

/** A scenario file as the registry test sees it: its case id, and whether it ends by asserting who the owner heard. */
export interface ScenarioFile {
  readonly id: string;
  readonly assertsOwnerHeard: boolean;
}

/** Every way the registry and the scenario files can disagree, each as one sentence. Empty when they agree. */
export function registryProblems(cases: readonly ProofCase[], files: readonly ScenarioFile[]): readonly string[] {
  const problems: string[] = [];
  const known = new Set<string>();
  for (const entry of cases) {
    if (known.has(entry.id)) problems.push(`${entry.id}: listed twice`);
    known.add(entry.id);
  }
  for (const group of CASE_GROUPS)
    for (let n = 1; n <= SITE_CASE_COUNTS[group]; n++)
      if (!known.has(`${group}-${String(n)}`)) problems.push(`${group}-${String(n)}: a site case with no entry`);
  const expected = new Set(
    CASE_GROUPS.flatMap(group =>
      Array.from({ length: SITE_CASE_COUNTS[group] }, (_, i) => `${group}-${String(i + 1)}`),
    ),
  );
  for (const entry of cases) {
    if (!expected.has(entry.id)) problems.push(`${entry.id}: an entry for a case the site does not have`);
    if (entry.status === 'pending' && entry.slice.trim() === '')
      problems.push(`${entry.id}: pending, but names no slice`);
  }
  const byId = new Map(files.map(file => [file.id, file]));
  for (const file of files) {
    const entry = cases.find(candidate => candidate.id === file.id);
    if (entry === undefined) problems.push(`${file.id}: a scenario file for an unknown case id`);
    else if (entry.status !== 'scenario')
      problems.push(`${file.id}: a scenario file, but the registry says ${entry.status}`);
    if (!file.assertsOwnerHeard) problems.push(`${file.id}: the scenario never asserts who the owner heard`);
  }
  for (const entry of cases)
    if (entry.status === 'scenario' && !byId.has(entry.id))
      problems.push(`${entry.id}: marked scenario, but scenarios/${entry.id}.test.ts does not exist`);
  return problems;
}
