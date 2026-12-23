import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// WHERE the second look at a slow file happens (docs/standards/ci-cd, the 30 s gate): at the END OF EACH TEST JOB (`slow-files.ts record`),
// and the judge job reads the record (`junit --recorded --alone=`). These tests hold each caller to that, and the workflow's uploads and
// downloads to carrying the record from the one to the other. A judge that ran the file itself would run it in a job with no setup of its own.
const ROOT = join(import.meta.dir, '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const at = (text: string, needle: string, from = 0): number => {
  const index = text.indexOf(needle, from);
  if (index < 0) throw new Error(`not found after ${String(from)}: ${needle}`);
  return index;
};

test('quick.sh: a --job run records its second looks before it stops, the judge reads them, a local run looks itself', () => {
  const quick = read('scripts/ci/quick.sh');
  const record = at(quick, 'slow-files.ts record --out="coverage/ci/quick/slow-alone-${only_job}.tsv"');
  const jobStops = at(quick, 'if [[ -n ${only_job} ]]; then');
  const parts = at(quick, './scripts/ci/quick.sh --part -- "${test_parts[@]}"');
  expect(parts).toBeLessThan(record);
  expect(jobStops).toBeLessThan(record);
  expect(record).toBeLessThan(at(quick, '  exit "${status}"\nfi', record));
  // The judge: --recorded plus one --alone per record, only in --judge; the same call is the local run's, without them.
  expect(quick).toContain("find coverage/ci/quick -name 'slow-alone-*.tsv'");
  expect(quick).toContain('slow_args=(--recorded)');
  expect(quick).toContain('slow-files.ts junit "${slow_args[@]}" "${slow_reports[@]}"');
  expect(at(quick, 'if [[ ${judge_only} == 1 ]]; then\n  slow_args')).toBeLessThan(
    at(quick, 'slow-files.ts junit "${slow_args[@]}"'),
  );
  // The record is made only where tests ran: a --judge never records.
  expect(quick.match(/bun scripts\/ci\/slow-files\.ts record/gu)?.length).toBe(1);
});

test('integration.sh: a shards run records its second looks before it stops, the ledger reads them, a local run looks itself', () => {
  const integration = read('scripts/ci/integration.sh');
  const shardsEnd = at(integration, 'if [[ ${mode} == "shards" ]]; then\n  # The second look');
  const record = at(integration, 'slow-files.ts record --out="coverage/int/slow-alone-${job}.tsv"');
  expect(shardsEnd).toBeLessThan(record);
  expect(at(integration, './scripts/ci/parallel.sh coverage/ci/int')).toBeLessThan(record);
  expect(record).toBeLessThan(at(integration, '  exit "${status}"\nfi\njudge', record));
  expect(integration).toContain("find coverage/int -name 'slow-alone-*.tsv'");
  expect(integration).toContain('if [[ ${mode} == ledger ]]; then\n    slow_args=(--recorded)');
  expect(integration).toContain('slow-files.ts junit "${slow_args[@]}" "${slow_reports[@]}"');
  expect(integration.match(/bun scripts\/ci\/slow-files\.ts record/gu)?.length).toBe(1);
});

test('ci.yaml carries each record from its test job to its judge: uploaded with the reports, merged into the folder the judge reads', () => {
  const ci = read('.github/workflows/ci.yaml');
  // Quick shards upload coverage/ci/quick/*.tsv (slow-alone-<job>.tsv) inside coverage-quick-<part>; the judge merges them into coverage/.
  const quickUpload = ci.slice(
    at(ci, 'name: coverage-quick-${{ matrix.part }}') - 200,
    at(ci, 'name: coverage-quick-${{ matrix.part }}') + 400,
  );
  expect(quickUpload).toContain('coverage/ci/quick/*.tsv');
  expect(ci).toContain('pattern: coverage-quick-*\n          merge-multiple: true\n          path: coverage');
  // Integration shards upload coverage/int/ (slow-alone-<job>.tsv rides there); the ledger job merges every part into coverage/int.
  const intUpload = ci.slice(
    at(ci, 'name: coverage-int-${{ matrix.part }}') - 200,
    at(ci, 'name: coverage-int-${{ matrix.part }}') + 200,
  );
  expect(intUpload).toContain('path: coverage/int/');
  expect(ci).toContain('pattern: coverage-int-*\n          merge-multiple: true\n          path: coverage/int');
});
