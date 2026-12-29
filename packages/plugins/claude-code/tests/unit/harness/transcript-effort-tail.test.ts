import { describe, it } from 'bun:test';
import should from 'should';
import { parseTail } from '../../../daemon/lib/harness/transcript.ts';

/** A line Claude Code 2.1.353 writes itself for a command it ran in the pane, and an answer; made-up ids. */
const at = '2027-01-15T09:00:01.000Z';
const local = (content: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'user',
    timestamp: at,
    rowSource: 'local',
    isSidechain: false,
    message: { role: 'user', content },
    ...over,
  });
const answer = (over: Record<string, unknown>) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: { id: 'm1', model: 'claude-opus-5-6', role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    ...over,
  });
const settings = (line: string) =>
  parseTail(`${line}\n`, false).filter(record => record.kind === 'settings') as unknown;
const said = (words: string) => `<local-command-stdout>${words}</local-command-stdout>`;

describe('a level set in the pane, in the tail of Claude Code', () => {
  it.each([
    ['high', said('Set effort level to high (saved as your default for new sessions): Comprehensive implementation')],
    ['max', said('Set effort level to max (this session only): Maximum capability with deepest reasoning.')],
    ['auto', said('Effort level set to auto')],
  ])('should say %s, with its instant, from the line the program answers the command with', (level, content) => {
    should(settings(local(content))).eql([{ kind: 'settings', at, setEffort: level }]);
  });

  it.each([
    [
      'a wrong word',
      local(said('Unknown option: nonsense. Options: low, medium, high, xhigh, max, auto, ultracode [on|off]')),
    ],
    ['a mode', local(said('Ultracode on (this session only): dynamic workflows on every task. Effort stays medium.'))],
    ['the command without its answer', local('<command-name>/effort</command-name>\n<command-args></command-args>')],
    ['another command', local(said('Set model to `Sonnet 5.5` and saved as your default for new sessions'))],
    [
      'the same words in a message',
      local(said('Set effort level to max'), { rowSource: undefined, origin: { kind: 'human' } }),
    ],
    ['the same words within the answer of another command', local(said('note: Set effort level to max'))],
    ['a helper’s record', local(said('Set effort level to max'), { isSidechain: true })],
    // A skill or a command of the person's that names its own level: both fields of its answers hold it, for that turn.
    ['the level of an answer', answer({ effort: 'max', perTurnEffort: 'max' })],
  ])('should say nothing for %s', (_name, line) => {
    should(settings(line)).eql([]);
  });
});
