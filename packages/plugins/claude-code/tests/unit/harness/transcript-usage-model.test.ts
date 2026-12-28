import { describe, it } from 'bun:test';
import should from 'should';
import continued from '../../fixtures/claude-2.1.353-limit/oauth-five-hour-continued.jsonl' with { type: 'text' };
import apiKey429 from '../../fixtures/claude-2.1.353-limit/apikey-429.jsonl' with { type: 'text' };
import { parseUsage } from '../../../daemon/lib/harness/transcript.ts';

/**
 * Which model a turn's usage names. Claude Code writes a record of its own (model `<synthetic>`, 0 tokens) when it meets a
 * limit or an API error; the fixtures are such real records. No model spoke them, so they name none.
 */

/** One assistant line as Claude writes it, with this model and these counts. */
const line = (model: string, usage: Readonly<Record<string, number>>): string =>
  JSON.stringify({ type: 'assistant', uuid: 'a', timestamp: '2026-11-01T10:00:05.000Z', message: { model, usage } });

const NOTHING = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const models = (text: string): readonly (string | undefined)[] => parseUsage(text).map(turn => turn.model);

describe('the model a turn’s usage names', () => {
  it('should name no model on a limit notice, and the real one on the answer after it', () => {
    // Act
    const turns = parseUsage(continued);

    // Assert
    should(turns.map(turn => turn.model)).eql([undefined, 'claude-sonnet-5-5']);
    should(turns[0]).not.have.property('model');
    should(turns.map(turn => [turn.turn, turn.inputTokens, turn.outputTokens])).eql([
      [1, 0, 0],
      [2, 10, 5],
    ]);
  });

  it('should name no model on an API error', () => {
    should(models(apiKey429)).eql([undefined]);
  });

  it('should name no model when the record leaves its cache counts out', () => {
    should(models(line('<synthetic>', { input_tokens: 0, output_tokens: 0 }))).eql([undefined]);
  });

  it.each([['input_tokens'], ['output_tokens'], ['cache_read_input_tokens'], ['cache_creation_input_tokens']])(
    'should keep the name as written when the record states %s, so nothing is charged at another model’s rate',
    count => {
      should(models(line('<synthetic>', { ...NOTHING, [count]: 1 }))).eql(['<synthetic>']);
    },
  );

  it('should keep the name of a real model that spent nothing', () => {
    should(models(line('claude-opus-5-5', NOTHING))).eql(['claude-opus-5-5']);
  });
});
