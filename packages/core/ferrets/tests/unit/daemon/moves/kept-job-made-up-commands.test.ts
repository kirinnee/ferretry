import { expect, it } from 'bun:test';
import { isJobAttachCommand, startedJob } from '@ferretry/std';
import { classifyAroundMoveRequest } from '../../../../daemon/lib/moves/command-classifier.ts';
import { claudeShell } from '../../../support/daemon/claude-shell.ts';

/**
 * Made-up commands around a kept job, of which the test KNOWS whether the shell has anything else to do: joined in every way a shell joins
 * two, in the three kinds of quotes, up to three shells deep. A fixed seed, so a red one is the same one again.
 */
interface MadeUp {
  readonly text: string;
  /** Something of the ferret's stands beside the kept job. */
  readonly more: boolean;
  /** The command lines of the calls that start a job and run now, as a process has them: without the quotes. */
  readonly running: readonly string[];
}

let seed = 20_261_230;
const next = (): number => {
  seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
  return seed / 0x80000000;
};
const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T;

const QUOTED = [
  (text: string) => `'${text.replaceAll("'", `'"'"'`)}'`,
  (text: string) => `'${text.replaceAll("'", `'\\''`)}'`,
  (text: string) => `"${text.replaceAll(/[\\"$`]/gu, mark => `\\${mark}`)}"`,
];
const JOBS = ['make', 'cd /w && make', 'a; b', 'one\ntwo', "echo 'x' && y", 'echo "q; r"', 'a # b', 'x || y'];
const JOINED = ['; ', ' && ', ' || ', ' & ', '\n', ' ;', '&&', '\n\n', '\r\n', ' \\\n && '];

function kept(call: string): MadeUp {
  const job = pick(JOBS);
  return { more: false, running: [`${call} ${job}`], text: `${call} ${pick(QUOTED)(job)}` };
}

function madeUp(depth: number): MadeUp {
  const kind = next();
  if (depth === 0 || kind < 0.3)
    return pick<() => MadeUp>([
      () => ({ more: false, running: [], text: 'fy job attach b' }),
      () => kept('fy job run --name b --'),
      () => kept('fy job run --'),
      () => {
        const [one, other] = [kept('fy job run --name b --'), kept('fy job run --name p --')];
        return { more: false, running: [...one.running, ...other.running], text: `${one.text} | ${other.text}` };
      },
    ])();
  const { text, ...rest } = madeUp(depth - 1);
  if (kind < 0.55)
    return { ...rest, text: `${pick(['bash -c', '/bin/bash -lc', 'sh -c', 'zsh -c'])} ${pick(QUOTED)(text)}` };
  if (kind < 0.65) return { ...rest, text: `${pick(['cd /w', 'echo hi'])}${pick(['; ', ' && ', '\n'])}${text}` };
  // Another kept job is work too: it has not started while the first one runs.
  const work = pick(['make install', './deploy.sh', 'git push', "fy job run --name c -- 'make c'"]);
  return { ...rest, more: true, text: next() < 0.75 ? text + pick(JOINED) + work : work + pick(JOINED) + text };
}

it('should never take a shell that has more to do for one that only carries the kept job, whatever the command looks like', () => {
  const shells = [
    (text: string) => claudeShell(text),
    (text: string) => claudeShell(text, 'bash', ''),
    (text: string) => `/bin/bash -lc ${text}`,
  ];
  const seen = { more: 0, alone: 0, known: 0 };
  const lost: string[] = [];
  for (let count = 0; count < 3_000; count += 1) {
    const { text, more, running } = madeUp(3);
    const starts = (command: string) => startedJob(command, 'fy');
    const verdict = classifyAroundMoveRequest(pick(shells)(text), 'exact', {
      isCall: command => isJobAttachCommand(command, 'fy'),
      starts,
      running: running.map(starts).filter(name => name !== undefined),
    });
    if (more) seen.more += 1;
    else seen.alone += 1;
    if (verdict !== 'safe_to_kill') continue;
    if (more) lost.push(text);
    else seen.known += 1;
  }

  expect(lost).toEqual([]);
  // Both kinds are there, and a kept job alone is known for one: a rule that held everything would lose nothing either.
  expect(seen.more).toBeGreaterThan(1_000);
  expect(seen.alone).toBeGreaterThan(1_000);
  expect(seen.known / seen.alone).toBeGreaterThan(0.9);
});
