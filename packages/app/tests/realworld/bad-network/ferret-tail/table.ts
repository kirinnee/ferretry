/**
 * `RESULTS-ferret-tail-before.md`: the H1–H20 table, one column per profile, every cell a measured number (M), a sentence
 * saying why there is none, or `failed (reason)`. Pure: the same results always render the same page.
 */
import { type ProfileResults, escapeCell } from '../results.ts';
import { ROWS } from './rows.ts';

const PROFILE_ORDER = ['clean', 'A', 'B'] as const;

export interface Report {
  /** The commit the base was measured at (the byte-budget PRs may or may not be in it). */
  readonly baseSha: string;
  /** What this run did: runs per cell and when. Times are the owner's (Pacific), written by the caller. */
  readonly runs: number;
  readonly when: string;
  /** Per profile: its results, or why it was not run (`not run (time)`). */
  readonly profiles: Readonly<Record<string, ProfileResults | string>>;
  /** What the rig's two network fakes said when they were exercised (name → one line). */
  readonly fakes: Readonly<Record<string, string>>;
}

const cellFor = (profile: ProfileResults | string | undefined, read: (p: ProfileResults) => string): string =>
  profile === undefined ? 'not run (time)' : typeof profile === 'string' ? profile : read(profile);

/** The whole page. */
export const renderReport = (report: Report): string => {
  const head = [
    '| Row | What | Target (G) | clean | A (800 ms, 256 kbit/s, 3 %) | B (2 s, 64 kbit/s, 10 %) |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  const rows = ROWS.map(
    row =>
      `| ${[row.id, row.what, row.target, ...PROFILE_ORDER.map(name => cellFor(report.profiles[name], row.read))]
        .map(escapeCell)
        .join(' | ')} |`,
  );
  const fakes = Object.entries(report.fakes).map(([name, line]) => `- **${name}:** ${line}`);
  return [
    '# Ferret-tail rig: BEFORE numbers (CORE-47)',
    '',
    `Measured on base \`${report.baseSha}\`, ${report.when} (Pacific time). ${report.runs} runs per cell where a cell says runs; median and worst. Every number is measured on this box (M): it is loaded, so read the numbers against each other and against the AFTER run on the same rig, not as a phone's. The link is the shaper's model (\`scripts/test/shaper/\`), not a real radio.`,
    '',
    "No model call and no login: the Claude ferret is the rig's stand-in `claude` plus a transcript the rig writes; the Codex app-server and the ACP agent are test-only fakes that the base cannot launch yet, so they are exercised by the rig itself (below) and wait for the tail PRs that consume them.",
    '',
    ...head,
    ...rows,
    '',
    "## The rig's fakes, exercised",
    '',
    ...(fakes.length === 0 ? ['- not run'] : fakes),
    '',
    '## How to read a cell',
    '',
    '- `x ms median / y ms worst (n runs)`: measured (M). `failed (reason)`: that many runs could not produce the number, with the reason.',
    '- `impossible today`: the base cannot do the thing. `tail-only`: the thing does not exist until the tail does.',
    '- `not run (time)`: the profile was skipped because the box could not afford it; it is never a silent gap.',
    '',
  ].join('\n');
};
