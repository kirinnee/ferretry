import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HARNESS_PLUGIN_IDS, Harnesses } from '@ferretry/core-ferrets/contract';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';

/**
 * A budget must count EVERY harness the build ships, so a new tool cannot fall through again (it did: OpenCode, Copilot, Kiro, dsh and
 * the Ferretry harness kept no transcript bytes and were counted as nothing). Each registered harness is in exactly ONE group:
 *
 * - BYTES: it gives Conversation the transcript bytes, and the fold reads them (`transcriptBytes` in the plugin's daemon code);
 * - REPORT: it keeps none and reports what it spent through its own usage reader (`usage.turns`), which the same fold reads as a
 *   page (`usagePageOf`);
 * - NOTHING: it reports nothing at all, so its login says "at least" and docs/budgets.md says so in a sentence that names it.
 *
 * The group is checked against what the plugin really offers, not only against a name.
 */
const BYTES: readonly string[] = ['claude-code', 'codex'];
const REPORT: readonly string[] = [
  'opencode',
  'copilot',
  'kiro',
  'dsh',
  'ferretry-free',
  'ferretry-strict',
  // Antigravity reads its usage through the ACP readers like Kiro; the tool itself sends none (see NOTHING_DOC).
  'antigravity',
];
const NOTHING: readonly string[] = [];
/** The sentence docs/budgets.md must hold for a tool that reports nothing in practice. */
const NOTHING_DOC: ReadonlyMap<string, RegExp> = new Map([['antigravity', /Antigravity[^.]*reports no usage/u]]);

interface Offer {
  /** The plugin id that registers the key. */
  readonly plugin: string;
  readonly bytes: boolean;
  readonly report: boolean;
}

/** What is wrong, in words that say what to do; empty when every harness is in exactly one group that matches what it offers. */
function harnessProblems(
  offers: ReadonlyMap<string, Offer>,
  groups: {
    readonly bytes: readonly string[];
    readonly report: readonly string[];
    readonly nothing: readonly string[];
  },
  docs: string,
): string[] {
  const problems: string[] = [];
  for (const [key, offer] of offers) {
    const inGroups = [
      groups.bytes.includes(key) ? 'BYTES' : undefined,
      groups.report.includes(key) ? 'REPORT' : undefined,
      groups.nothing.includes(key) ? 'NOTHING' : undefined,
    ].filter(group => group !== undefined);
    if (inGroups.length === 0)
      problems.push(
        `harness "${key}" (plugin ${offer.plugin}) is in no group: a budget would count it as nothing. Put it in BYTES (it gives Conversation transcript bytes), REPORT (it reports spend through usage.turns) or NOTHING (it reports nothing; then add its sentence to docs/budgets.md).`,
      );
    if (inGroups.length > 1)
      problems.push(`harness "${key}" is in ${inGroups.join(' and ')}: it must be in exactly one group.`);
    if (groups.bytes.includes(key) && !offer.bytes)
      problems.push(`harness "${key}" is in BYTES but plugin ${offer.plugin} offers no transcriptBytes.`);
    if (groups.report.includes(key) && !offer.report)
      problems.push(`harness "${key}" is in REPORT but plugin ${offer.plugin} offers no usage.turns reader.`);
    if (groups.nothing.includes(key) && !new RegExp(`${key}[^.]*reports no usage`, 'u').test(docs))
      problems.push(
        `harness "${key}" is in NOTHING but docs/budgets.md has no sentence "${key} ... reports no usage".`,
      );
  }
  for (const key of [...groups.bytes, ...groups.report, ...groups.nothing])
    if (!offers.has(key))
      problems.push(`harness "${key}" is in a group but no plugin registers it any more: take it out.`);
  return problems;
}

const sourcesOf = (directory: string): string => {
  let text = '';
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.tsx?$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    if (path.includes('/tests/') || path.includes('/node_modules/')) continue;
    text += `${readFileSync(path, 'utf8')}\n`;
  }
  return text;
};

const root = fileURLToPath(new URL('../../../../../../', import.meta.url));

async function realOffers(): Promise<ReadonlyMap<string, Offer>> {
  const workspace = loadWorkspace(root);
  const manifests = await loadManifests({
    ...workspace,
    subsystems: workspace.subsystems.filter(pkg => HARNESS_PLUGIN_IDS.includes(pkg.id ?? '')),
  });
  expect(manifests.failures).toEqual([]);
  const offers = new Map<string, Offer>();
  for (const { manifest, pkg, id } of manifests.loaded) {
    const keys = (manifest.hooks?.takes ?? []).flatMap(take =>
      take.hook.name === Harnesses.name && take.key !== undefined ? [take.key] : [],
    );
    if (keys.length === 0) continue;
    const source = sourcesOf(join(root, pkg.rel, 'daemon'));
    for (const key of keys)
      offers.set(key, {
        plugin: id,
        bytes: /transcriptBytes/u.test(source),
        // Its own usage reader, or the ACP readers (`acpHarnessReaders`) that every ACP tool shares.
        report: /turns\s*[(:]|async turns\b|acpHarnessReaders/u.test(source),
      });
  }
  return offers;
}

test('every harness the build ships is counted by a budget, in exactly one group that matches what its plugin offers', async () => {
  const docs = readFileSync(join(root, 'docs', 'budgets.md'), 'utf8').replaceAll('\n', ' ');
  const offers = await realOffers();
  expect(harnessProblems(offers, { bytes: BYTES, report: REPORT, nothing: NOTHING }, docs)).toEqual([]);
  // A tool that reports nothing in practice is said in the doc.
  for (const [, sentence] of NOTHING_DOC) expect(docs).toMatch(sentence);
});

test('a harness in no group, in two groups, or in a group its plugin does not offer is red, with words that say what to do', () => {
  const offers = new Map<string, Offer>([
    ['made-up', { plugin: 'made-up-plugin', bytes: false, report: true }],
    ['claude-code', { plugin: 'claude-code', bytes: true, report: true }],
    ['opencode', { plugin: 'opencode', bytes: false, report: false }],
  ]);
  const problems = harnessProblems(
    offers,
    { bytes: ['claude-code'], report: ['claude-code', 'opencode'], nothing: ['gone'] },
    '',
  );
  expect(problems.join('\n')).toContain('harness "made-up" (plugin made-up-plugin) is in no group');
  expect(problems.join('\n')).toContain('harness "claude-code" is in BYTES and REPORT');
  expect(problems.join('\n')).toContain(
    'harness "opencode" is in REPORT but plugin opencode offers no usage.turns reader',
  );
  expect(problems.join('\n')).toContain('harness "gone" is in a group but no plugin registers it any more');
  // And green once each stands in the one group that matches.
  expect(
    harnessProblems(
      new Map([['made-up', { plugin: 'made-up-plugin', bytes: false, report: true }]]),
      { bytes: [], report: ['made-up'], nothing: [] },
      '',
    ),
  ).toEqual([]);
});
