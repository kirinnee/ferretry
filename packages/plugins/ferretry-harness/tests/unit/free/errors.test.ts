import { describe, expect, test } from 'bun:test';
import { rejectsTranscriptEdit } from '../../../agent/modes/free/lib/errors.ts';

describe('which refused requests blame the edited history (ModelError.rejects_transcript_edit)', () => {
  test('any 400, or one the provider adapter gave no status for, does', () => {
    expect(rejectsTranscriptEdit(400, 'messages.3: tool_use ids were found without tool_result')).toBe(true);
    expect(rejectsTranscriptEdit(400, 'nope')).toBe(true);
    expect(rejectsTranscriptEdit(undefined, 'the request was refused')).toBe(true);
  });

  test('a 422 does only when the sentence points into the content of messages or input', () => {
    expect(rejectsTranscriptEdit(422, 'input[2].content: missing field `text`')).toBe(true);
    expect(rejectsTranscriptEdit(422, 'messages.1.content invalid type: expected string')).toBe(true);
    expect(rejectsTranscriptEdit(422, 'No tool call found for function call output with call_id x')).toBe(true);
    expect(rejectsTranscriptEdit(422, 'tools[0].name: missing field')).toBe(false);
    expect(rejectsTranscriptEdit(422, 'input[2].content is long')).toBe(false);
  });

  test('other statuses do not', () => {
    expect(rejectsTranscriptEdit(429, 'slow down')).toBe(false);
    expect(rejectsTranscriptEdit(401, 'no')).toBe(false);
    expect(rejectsTranscriptEdit(500, 'oops')).toBe(false);
  });
});
