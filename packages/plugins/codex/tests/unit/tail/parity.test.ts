import { describe, expect, it } from 'bun:test';
import { CodexTranscriptParser } from '../../../daemon/lib/transcript/codex.ts';
import { fixtureBytes, read, turnOf } from './support.ts';

type Phase = 'working' | 'idle' | undefined;

/**
 * The turn today's turn watch reads from a rollout: this plugin's parser gives the events, and the watch's own fold
 * (`transcriptTurnPhase`, core ferrets `peers/turn.ts`) reads them from the END. The fold is mirrored here because a
 * plugin does not import another package's daemon internals; it is four rules, listed in that function's own comment.
 */
function todaysTurn(text: string): Phase {
  const parser = new CodexTranscriptParser();
  const events = text
    .split('\n')
    .filter(one => one !== '')
    .flatMap(
      (one, index) =>
        parser.parseRecord(JSON.parse(one) as unknown, { source: 'rollout.jsonl', line: index + 1 }).events,
    );
  for (const event of [...events].reverse()) {
    if (event.kind === 'turn') return event.state === 'started' ? 'working' : 'idle';
    if (['usage', 'settings', 'attachment', 'error'].includes(event.kind)) continue;
    if (event.role === 'system' || event.role === 'developer') continue;
    return 'working';
  }
  return undefined;
}

/** The usage today's reader takes from a rollout: its newest `usage` event's input and output counts. */
function todaysUsage(text: string): readonly [number | undefined, number | undefined] | undefined {
  const parser = new CodexTranscriptParser();
  const usages = text
    .split('\n')
    .filter(one => one !== '')
    .flatMap(
      (one, index) =>
        parser.parseRecord(JSON.parse(one) as unknown, { source: 'rollout.jsonl', line: index + 1 }).events,
    )
    .flatMap(event => (event.kind === 'usage' ? [event.usage] : []));
  const last = usages.at(-1);
  return last === undefined ? undefined : [last.inputTokens, last.outputTokens];
}

const NAMES = [
  'plain-turn',
  'tool-turn',
  'approval-turn',
  'aborted-turn',
  'compaction',
  'two-turns',
  'failed-turn',
] as const;

/**
 * Where the translator disagrees with today's watch ON PURPOSE, as `<fixture>@<line count>`. None on these fixtures:
 * the register reads the same turn at every line. (What it does differently is elsewhere and listed in the PR: the
 * person's words come from the `user_message` event, a usage row that counts only cache or reasoning tokens is no
 * change, and a turn's failure is not a record.)
 */
const DISAGREEMENTS: Readonly<Record<string, readonly [today: Phase, now: Phase]>> = {};

describe('the turn register agrees with the turn watch', () => {
  for (const version of ['0.145.0', '0.170.0']) {
    for (const name of NAMES) {
      it(`${name} (Codex ${version}) at every line`, () => {
        const text = new TextDecoder().decode(fixtureBytes(version, name));
        const lines = text.split('\n').filter(one => one !== '');
        for (let count = 1; count <= lines.length; count += 1) {
          const prefix = `${lines.slice(0, count).join('\n')}\n`;
          const today = todaysTurn(prefix);
          const raw = turnOf(read(new TextEncoder().encode(prefix)));
          const now = raw === undefined ? undefined : raw === 'working' ? 'working' : 'idle';
          const disagreement = DISAGREEMENTS[`${name}@${count}`];
          expect<unknown>([name, count, now]).toEqual([
            name,
            count,
            disagreement === undefined ? today : disagreement[1],
          ]);
        }
      });

      it(`${name} (Codex ${version}) ends on the usage today's reader ends on`, () => {
        const text = new TextDecoder().decode(fixtureBytes(version, name));
        const op = read(fixtureBytes(version, name)).registers.find(register => register.register === 'usage');
        const now = op?.register === 'usage' ? [op.value.inputTokens, op.value.outputTokens] : undefined;
        expect<unknown>(now).toEqual(todaysUsage(text));
      });
    }
  }
});
