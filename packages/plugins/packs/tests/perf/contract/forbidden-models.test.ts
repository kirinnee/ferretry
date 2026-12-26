import { describe, expect, test } from 'bun:test';
import { MAX_ROUTING_PROMPT_CHARS, modelVocabulary, type PackFleetModel, promptBans } from '../../../contract/index.ts';

/**
 * The ban reader runs on every `fy recommend`, preview and start, for everybody on the daemon, so a prompt must never cost it
 * seconds. Cap (D): a routing prompt is at most `MAX_ROUTING_PROMPT_CHARS` characters, and the reader takes no more
 * than that of a file edited by hand. Each shape below is the worst the old reader had (it grew with the cube of the length:
 * 6.6 s for 1,200 characters (the limit then) of "never ") and must now stay far under the half second asked here. Names are invented.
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

describe('the ban reader on the worst a routing prompt may hold', () => {
  test.each([
    ['never ', 'never '.repeat(MAX_ROUTING_PROMPT_CHARS / 6)],
    ['never X or ', 'never model-a or '.repeat(MAX_ROUTING_PROMPT_CHARS / 17)],
    ['X, ', 'model-a, '.repeat(MAX_ROUTING_PROMPT_CHARS / 9)],
    ['not and line breaks', 'not\n'.repeat(MAX_ROUTING_PROMPT_CHARS / 5)],
    ['one word', 'a'.repeat(MAX_ROUTING_PROMPT_CHARS)],
    ['a dashed word', 'nova-9-old '.repeat(MAX_ROUTING_PROMPT_CHARS / 11)],
    ['ask me first', 'model-a only with my yes, '.repeat(MAX_ROUTING_PROMPT_CHARS / 26)],
    ['dashed words and nots', 'a-b-gpt-6 not '.repeat(MAX_ROUTING_PROMPT_CHARS / 14)],
    ['only with my yes', 'only with my yes '.repeat(MAX_ROUTING_PROMPT_CHARS / 17)],
    ['ask me first, ahead', 'ask me first before model-a or any Astra model '.repeat(MAX_ROUTING_PROMPT_CHARS / 48)],
    ['a dot name', 'never nova-6.3-sol, '.repeat(MAX_ROUTING_PROMPT_CHARS / 19)],
    ['more than it reads', 'never model-b '.repeat((MAX_ROUTING_PROMPT_CHARS / 14) * 3)],
  ])('%s', (_what, prompt) => {
    const started = performance.now();
    promptBans(prompt, vocabulary);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
