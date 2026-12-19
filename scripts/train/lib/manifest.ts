/**
 * The train's identity in git: the branch name, the empty `chore(train): manifest` commit whose trailers name the
 * members, and the words of the train PR. The manifest lives in git, not only in a PR body, so a lost cache is
 * rebuilt from GitHub alone.
 */
import { type Member, MANIFEST_SUBJECT } from './types.ts';

export const trainBranch = (n: number): string => `train/${n}`;
export const probeBranch = (n: number, k: number): string => `train-probe/${n}-${k}`;

export function trainNumberOf(ref: string): number | undefined {
  const match = /^train\/(\d+)$/u.exec(ref);
  return match === null ? undefined : Number(match[1]);
}

export interface Manifest {
  readonly n: number;
  readonly baseSha: string;
  readonly members: readonly Member[];
}

export function formatManifest(manifest: Manifest): string {
  const lines = [MANIFEST_SUBJECT, '', `Train: ${manifest.n}`, `Base: ${manifest.baseSha}`];
  for (const m of manifest.members) lines.push(`Pr: #${m.pr} ${m.sha}`);
  return `${lines.join('\n')}\n`;
}

/** Strict: a message that is not exactly a manifest (subject, `Train`, `Base`, at least one `Pr`) is undefined. */
export function parseManifest(message: string): Manifest | undefined {
  const lines = message.split(/\r?\n/u).filter(line => line.trim() !== '');
  if (lines[0] !== MANIFEST_SUBJECT) return undefined;
  let n: number | undefined;
  let baseSha: string | undefined;
  const members: Member[] = [];
  for (const line of lines.slice(1)) {
    const train = /^Train: (\d+)$/u.exec(line);
    const base = /^Base: ([0-9a-f]{7,40})$/u.exec(line);
    const pr = /^Pr: #(\d+) ([0-9a-f]{7,40})$/u.exec(line);
    if (train !== null) n = Number(train[1]);
    else if (base !== null) baseSha = base[1];
    else if (pr !== null) members.push({ pr: Number(pr[1]), sha: pr[2] as string });
    else return undefined;
  }
  if (n === undefined || baseSha === undefined || members.length === 0) return undefined;
  return { n, baseSha, members };
}

const refs = (members: readonly Member[]): string => members.map(m => `#${m.pr}`).join(' ');

export function trainTitle(n: number, members: readonly Member[]): string {
  return `chore(train): train ${n} — ${refs(members)} (${members.length} ${members.length === 1 ? 'PR' : 'PRs'})`;
}

export function landSubject(n: number, members: readonly Member[]): string {
  return `chore(train): land train ${n} (${refs(members)})`;
}

export interface BodyMember extends Member {
  readonly title: string;
  readonly readyCiUrl?: string;
  readonly reason: string;
}

export interface TrainBody {
  readonly n: number;
  readonly baseSha: string;
  readonly members: readonly BodyMember[];
  readonly leftOut: readonly { readonly pr: number; readonly reason: string }[];
  /** The phase sentence: `running`, `red: finding the culprit`, `ejected #3601`, `green: waiting for a lead to merge`. */
  readonly phase: string;
}

/** The train PR body. Only the cutter writes it, once per change of phase. */
export function trainBody(body: TrainBody): string {
  const rows = body.members.map(
    m =>
      `| #${m.pr} | \`${m.sha.slice(0, 10)}\` | ${m.readyCiUrl === undefined ? '-' : `[run](${m.readyCiUrl})`} | ${m.reason} |`,
  );
  const out = body.leftOut.map(l => `- #${l.pr}: ${l.reason}`);
  return [
    `Train ${body.n} on \`${body.baseSha.slice(0, 10)}\`. Written by the cutter; do not edit.`,
    '',
    `**Phase:** ${body.phase}`,
    '',
    '| PR | Head | Ready CI | Why here |',
    '| --- | --- | --- | --- |',
    ...rows,
    ...(out.length > 0 ? ['', '**Left out**', ...out] : []),
    '',
  ].join('\n');
}
