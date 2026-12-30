/**
 * THE LINE A FERRET IS TOLD TO TYPE TO START A WATCH ANEW, as words (no process): every flag of the spec, each value in single quotes. What a real shell and the real
 * `fy` make of it is the integration tier's (`watch-restart-line-shell.test.ts`, `shown-commands-run.test.ts`).
 */
import { describe, expect, test } from 'bun:test';
import { restartLine } from '../../daemon/lib/watch/wake.ts';
import { spec } from '../support/watch-rig.ts';

const NOW = Date.parse('2026-12-30T12:00:00Z');

describe('the line of a watch to start anew', () => {
  test('every part of the spec is in it, each value in single quotes', () => {
    const line = restartLine(
      'F1',
      spec({
        probe: { kind: 'command', target: "grep 'a b' x | wc -l $HOME", timeoutSec: 20 },
        everySec: 60,
        window: { until: '2026-12-31T08:00:00.000Z' as never },
        rules: [
          { kind: 'contains', text: "it's", ignoreCase: false },
          { kind: 'contains', text: 'warn', ignoreCase: true },
          { kind: 'not-contains', text: 'ok', ignoreCase: false },
          { kind: 'not-contains', text: 'fine', ignoreCase: true },
          { kind: 'threshold', op: 'above', limit: 5 },
          { kind: 'threshold', op: 'below', limit: 2 },
          { kind: 'exit-nonzero' },
          { kind: 'changed' },
        ],
        wake: 'fy-lead',
        decisionApi: true,
        modelFilter: true,
      }),
      NOW,
    );
    expect(line).toBe(
      [
        "fy watch start F1 --probe 'command' --target 'grep '\\''a b'\\'' x | wc -l $HOME' --every 60 --timeout 20",
        "--rule 'contains:it'\\''s' --rule 'icontains:warn' --rule 'not-contains:ok' --rule 'inot-contains:fine'",
        "--rule 'above:5' --rule 'below:2' --rule 'exit-nonzero' --rule 'changed'",
        "--until '2026-12-31T08:00:00.000Z' --wake 'fy-lead' --api --model",
      ].join(' '),
    );
  });

  test('an end that has passed is left out, and a watch with none has no --until', () => {
    expect(restartLine('F1', spec({ window: { until: '2026-12-29T08:00:00.000Z' as never } }), NOW)).not.toContain(
      '--until',
    );
    expect(restartLine('F1', spec(), NOW)).not.toContain('--until');
  });
});
