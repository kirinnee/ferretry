import { describe, expect, it } from 'bun:test';
import type { HarnessTailRecord } from '@ferretry/core-ferrets/contract';
import { parseTail } from '../../../daemon/lib/harness/transcript.ts';
import { fixtureBytes, read, turnOf } from './support.ts';

/**
 * The turn today's turn watch reads from a transcript: `parseTail` (this plugin) gives the records, and the watch's own
 * fold (`transcriptTurnPhase`, core ferrets `peers/turn.ts`) reads them from the END. The fold is mirrored here because a
 * plugin does not import another package's daemon internals; it is five rules, listed in that function's own comment.
 */
function todaysTurn(records: readonly HarnessTailRecord[]): 'working' | 'idle' | undefined {
  for (const record of [...records].reverse()) {
    if (record.kind === 'turn') return record.state === 'started' ? 'working' : 'idle';
    if (['usage', 'settings', 'error', 'compaction'].includes(record.kind)) continue;
    if (record.kind === 'message' && (record.role === 'system' || record.role === 'developer')) continue;
    return 'working';
  }
  return undefined;
}

const FIXTURES: readonly [string, string][] = [
  ['2.1.317', 'plain-turn'],
  ['2.1.317', 'tool-turn'],
  ['2.1.327', 'plain-turn'],
  ['2.1.327', 'tool-turn'],
  ['2.1.327', 'multi-tool-turn'],
  ['2.1.327', 'interrupted-turn'],
  ['2.1.327', 'compaction-auto'],
  ['2.1.327', 'compaction-manual'],
  ['2.1.327', 'sidechain-turn'],
  ['2.1.327', 'queued-prompt-turn'],
];

/** The two places the translator disagrees with today's watch ON PURPOSE, as `<fixture>@<line count>`. */
const DISAGREEMENTS: Readonly<Record<string, readonly [today: string, now: string]>> = {
  // Claude writes "[Request interrupted by user…]" and stops; today the watch keeps reading `working` until the pane says otherwise.
  'interrupted-turn@3': ['working', 'idle'],
  // A subagent's final reply (isSidechain) is not the main turn's end; today it reads as a completed turn mid-delegation.
  'sidechain-turn@3': ['idle', 'working'],
};

describe('the turn register agrees with the turn watch', () => {
  for (const [version, name] of FIXTURES) {
    it(`${name} (Claude ${version}) at every line`, () => {
      const text = new TextDecoder().decode(fixtureBytes(version, name));
      const lines = text.split('\n').filter(one => one !== '');
      for (let count = 1; count <= lines.length; count += 1) {
        const prefix = `${lines.slice(0, count).join('\n')}\n`;
        const today = todaysTurn(parseTail(prefix, false));
        const now = turnOf(read(new TextEncoder().encode(prefix)));
        const disagreement = DISAGREEMENTS[`${name}@${count}`];
        expect<unknown>([name, count, now]).toEqual([
          name,
          count,
          disagreement === undefined ? today : disagreement[1],
        ]);
        if (disagreement !== undefined) expect<unknown>(today).toBe(disagreement[0]);
      }
    });
  }
});
