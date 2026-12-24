import { describe, expect, test } from 'bun:test';
import { modelVocabulary, type PackFleetModel, promptBans } from '../../../contract/index.ts';

/**
 * The ban reader runs on every `fy recommend`, preview and start, for everybody on the daemon, so a prompt must never cost it
 * seconds. Cap (D): a routing prompt is at most 1,200 characters (`MAX_ROUTING_PROMPT_CHARS`), and the reader takes no more
 * than that of a file edited by hand. Each shape below is the worst the old reader had (it grew with the cube of the length:
 * 6.6 s for 1,200 characters of "never ") and must now stay far under the half second asked here. Names are invented.
 */
const model = (id: string, label: string): PackFleetModel => ({
  provider: 'acme',
  providerLabel: 'Acme',
  harness: 'claude-code',
  id,
  label,
  tier: 'balanced',
  efforts: ['low', 'high', 'max'],
  runtimes: ['acme-main'],
});
const vocabulary = modelVocabulary([model('model-a', 'Model A'), model('model-b', 'Model B')]);

describe('the ban reader on the worst 1,200 characters', () => {
  test.each([
    ['never ', 'never '.repeat(200)],
    ['never X or ', 'never model-a or '.repeat(70)],
    ['X, ', 'model-a, '.repeat(133)],
    ['not and line breaks', 'not\n'.repeat(240)],
    ['one word', 'a'.repeat(1_200)],
    ['more than it reads', 'never model-b '.repeat(400)],
  ])('%s', (_what, prompt) => {
    const started = performance.now();
    promptBans(prompt, vocabulary);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
