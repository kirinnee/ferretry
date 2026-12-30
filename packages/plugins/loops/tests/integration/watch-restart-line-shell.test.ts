/**
 * THE COMMAND A FERRET IS TOLD TO TYPE TO START A WATCH ANEW says the whole spec, each value in single quotes the way a shell reads it. Each row hands the printed line to
 * a real shell (the shell only splits it into the words `fy` would receive) and reads the words back with the CLI's own rule reader: the same spec comes out.
 */
import { describe, expect, test } from 'bun:test';
import { parseRuleFlag } from '../../cli/lib/watch-commands.ts';
import { restartLine } from '../../daemon/lib/watch/wake.ts';
import { spec } from '../support/watch-rig.ts';
// A real shell is a real process: this file is of the integration tier. The same line is run through the real `fy` in shown-commands-run.test.ts.

const NOW = Date.parse('2026-12-30T12:00:00Z');

/** What a shell makes of the line: one word per argument, printed NUL-separated by `printf` (nothing in the line is run). */
const wordsOf = (line: string): string[] => {
  const run = Bun.spawnSync(['bash', '-c', `set -f; printf '%s\\0' ${line}`], { env: { HOME: '/home/made-up' } });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().split('\0').slice(0, -1);
};
const flagValues = (words: readonly string[], flag: string): string[] =>
  words.flatMap((word, at) => (word === flag ? [words[at + 1] ?? ''] : []));

describe('the line of a watch to start anew, through a real shell', () => {
  const TARGET = 'grep "a b" x | wc -l $HOME `echo hi` $(id) ${secret:MADE_UP} it\'s';
  const full = spec({
    probe: { kind: 'command', target: TARGET, timeoutSec: 20 },
    everySec: 60,
    window: { until: '2026-12-31T08:00:00.000Z' as never },
    rules: [
      { kind: 'contains', text: 'ERROR it\'s "bad" $(x)', ignoreCase: false },
      { kind: 'contains', text: 'warn', ignoreCase: true },
      { kind: 'not-contains', text: 'ok', ignoreCase: false },
      { kind: 'not-contains', text: 'fine', ignoreCase: true },
      { kind: 'threshold', op: 'above', limit: 5 },
      { kind: 'exit-nonzero' },
      { kind: 'changed' },
    ],
    wake: 'fy-lead',
    decisionApi: true,
    modelFilter: true,
  });

  test('every word reaches fy as written: the target with both quote marks, $(...), a backtick and a secret’s name is nothing a shell runs or reads', () => {
    const words = wordsOf(restartLine('F1', full, NOW).replace(/^fy /u, ''));
    expect(words.slice(0, 3)).toEqual(['watch', 'start', 'F1']);
    expect(flagValues(words, '--probe')).toEqual(['command']);
    expect(flagValues(words, '--target')).toEqual([TARGET]);
    expect(flagValues(words, '--every')).toEqual(['60']);
    expect(flagValues(words, '--timeout')).toEqual(['20']);
    expect(flagValues(words, '--until')).toEqual(['2026-12-31T08:00:00.000Z']);
    expect(flagValues(words, '--wake')).toEqual(['fy-lead']);
    expect(words).toContain('--api');
    expect(words).toContain('--model');
  });

  test('each rule comes back as the same rule through the CLI’s own reader', () => {
    const words = wordsOf(restartLine('F1', full, NOW).replace(/^fy /u, ''));
    const back = flagValues(words, '--rule').map(word => {
      const parsed = parseRuleFlag(word);
      expect('rule' in parsed).toBe(true);
      return (parsed as { rule: unknown }).rule;
    });
    expect(back).toEqual(full.rules as never);
  });

  test('an end that has passed is left out, and a watch with none has no --until', () => {
    const past = spec({ window: { until: '2026-12-29T08:00:00.000Z' as never } });
    expect(restartLine('F1', past, NOW)).not.toContain('--until');
    expect(restartLine('F1', spec(), NOW)).not.toContain('--until');
  });
});
