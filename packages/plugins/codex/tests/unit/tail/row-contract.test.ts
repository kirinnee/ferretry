import { describe, expect, it } from 'bun:test';
import { AT, bytesOf, event, item, readPlaced as read } from './support.ts';

const PNG = 'data:image/png;base64,AAAA';

describe('Codex rollout: the row contract', () => {
  it('every record carries the place of its line: where it starts in the file and its own bytes, never a path', () => {
    const first = event('task_started', { turn_id: 'turn-a' });
    const second = item('message', { role: 'assistant', id: 'm1', content: [{ type: 'output_text', text: 'héllo' }] });
    const bytes = bytesOf(first, second);
    const start = new TextEncoder().encode(`${JSON.stringify(first)}\n`).length;
    const out = read(bytes, { from: 500 });
    expect<unknown>(out.records.map(record => [record.recordId, record.source])).toEqual([
      [
        'turn-a:start',
        { via: 'transcript', offset: 500, length: new TextEncoder().encode(JSON.stringify(first)).length },
      ],
      [
        'm1',
        { via: 'transcript', offset: 500 + start, length: new TextEncoder().encode(JSON.stringify(second)).length },
      ],
    ]);
  });

  it('a completed user item of only a picture is a user row with no text and its media type, and is still proven', () => {
    const out = read(
      bytesOf(
        event('item_completed', {
          turn_id: 'turn-a',
          item: { type: 'UserMessage', id: 'u1', client_id: 'c1', content: [{ type: 'image', image_url: PNG }] },
        }),
      ),
    );
    expect<unknown>(out.records).toMatchObject([{ recordId: 'u1', kind: 'user', images: ['image/png'] }]);
    expect(out.records[0]?.text).toBeUndefined();
    expect<unknown>(out.proofs).toEqual([{ key: 'c1', recordId: 'u1', via: 'transcript' }]);
  });

  it('words and pictures are one row; a picture whose type is not told is counted as image/unknown', () => {
    const out = read(
      bytesOf(
        event('item_completed', {
          turn_id: 'turn-a',
          item: {
            type: 'UserMessage',
            id: 'u2',
            content: [
              { type: 'text', text: 'look', text_elements: [] },
              { type: 'image', image_url: 'https://example.test/x.png' },
              { type: 'image', image_url: PNG },
            ],
          },
        }),
      ),
    );
    expect<unknown>(out.records).toMatchObject([
      { kind: 'user', text: 'look', images: ['image/unknown', 'image/png'] },
    ]);
  });

  it('an older user event carries its pictures as a list of urls', () => {
    const out = read(bytesOf(event('user_message', { message: 'see', images: [PNG] })));
    expect<unknown>(out.records).toMatchObject([{ kind: 'user', text: 'see', images: ['image/png'] }]);
  });

  it('a tool result holds the pictures of its output blocks and is failed when the harness says it did not succeed', () => {
    const out = read(
      bytesOf(
        item('function_call_output', {
          call_id: 'c1',
          output: [
            { type: 'output_text', text: 'shot' },
            { type: 'input_image', image_url: PNG },
          ],
        }),
        item('function_call_output', { call_id: 'c2', output: 'boom', success: false }),
        item('function_call_output', { call_id: 'c3', output: { content: 'nope', success: false } }),
        item('function_call_output', { call_id: 'c4', output: 'fine', success: true }),
      ),
    );
    expect<unknown>(out.records.map(record => [record.text, record.images, record.failed])).toEqual([
      ['shot', ['image/png'], undefined],
      ['boom', undefined, true],
      ['nope', undefined, true],
      ['fine', undefined, undefined],
    ]);
  });

  it('a warning or background notice of the harness is a note by the harness, and changes no turn', () => {
    const out = read(
      bytesOf(
        event('warning', { message: 'Context is nearly full' }),
        event('background_event', { message: 'indexing' }),
      ),
    );
    expect<unknown>(out.records.map(record => [record.kind, record.by, record.text, record.at])).toEqual([
      ['note', 'harness', 'Context is nearly full', AT],
      ['note', 'harness', 'indexing', AT],
    ]);
    expect<unknown>([out.registers, out.proofs]).toEqual([[], []]);
  });
});

describe('Codex rollout: a send proof comes with its record (the runtime stamps `sent` from the same batch)', () => {
  it('a completed item, an older user event and a turn-id proof each give their proof beside their own record', () => {
    const out = read(
      bytesOf(
        event('item_completed', {
          turn_id: 'turn-a',
          item: {
            type: 'UserMessage',
            id: 'u1',
            client_id: 'c1',
            content: [{ type: 'text', text: 'hi', text_elements: [] }],
          },
        }),
        event('task_started', { turn_id: 'turn-b' }),
        event('user_message', { message: 'older form' }),
      ),
    );
    expect(out.proofs.length).toBeGreaterThan(1);
    for (const proof of out.proofs) expect(out.records.some(record => record.recordId === proof.recordId)).toBe(true);
  });
});

describe('Codex rollout: what the harness injects as a user message is a note, never the person’s', () => {
  const bodies = [
    '<environment_context>\n  <cwd>/demo/project</cwd>\n</environment_context>',
    '<user_instructions>Invented standing instructions for the demo.</user_instructions>',
    '# AGENTS.md instructions for /demo/project\n\nInvented rules.',
    '<user_shell_command>ls demo</user_shell_command>',
    '<turn_aborted>The user interrupted the previous turn.</turn_aborted>',
  ];
  for (const text of bodies)
    it(`${text.slice(0, 24).replaceAll('\n', ' ')}…: one note by the harness, no proof, no user row`, () => {
      const out = read(bytesOf(item('message', { role: 'user', id: 'inj1', content: [{ type: 'input_text', text }] })));
      expect<unknown>(out.records).toMatchObject([{ recordId: 'inj1', kind: 'note', by: 'harness', text }]);
      expect<unknown>(out.proofs).toEqual([]);
      expect(out.records.some(record => record.kind === 'user')).toBe(false);
    });

  it('the response-item copy of the person’s own message stays no record (it is the completed item’s copy)', () => {
    const out = read(
      bytesOf(item('message', { role: 'user', content: [{ type: 'input_text', text: 'typed by a person' }] })),
    );
    expect<unknown>(out.records).toEqual([]);
  });
});
