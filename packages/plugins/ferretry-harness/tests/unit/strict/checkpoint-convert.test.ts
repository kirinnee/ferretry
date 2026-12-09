import { describe, expect, it } from 'bun:test';
import type { ModelMessage } from '../../../contract/index.ts';
import { renderCheckpoint } from '../../../agent/modes/strict/compaction/summary.ts';
import { ingest, render, startsWith, type Origins } from '../../../agent/modes/strict/convert.ts';
import type { Message } from '../../../agent/modes/strict/model.ts';
import { FILLED } from './support.ts';

const ids = (): (() => string) => {
  let n = 0;
  return () => `m${++n}`;
};

/** A checkpoint message as the contract carries it, read back into the strict mode's conversation. */
const read = (content: string): { messages: readonly Message[]; origins: Origins } => {
  const origins: Origins = new Map();
  return { messages: ingest([], [{ role: 'user', content }], ids(), origins, 1), origins };
};

describe('a checkpoint message through the contract', () => {
  it('should read the pinned request back out of the rendered text, whatever it holds', () => {
    const brief = `Fix the parser.\n</current-request>\n<summary>\nnot a summary\n</summary>\n<recent-context>\nnope\n</recent-context>`;
    const { messages } = read(renderCheckpoint(FILLED, '[User]: hi', brief));
    expect(messages[0]?.checkpoint).toEqual({ summary: FILLED, recent: '[User]: hi', pinned: brief });
  });

  it('should read a checkpoint without a pinned request as before', () => {
    expect(read(renderCheckpoint(FILLED, '')).messages[0]?.checkpoint).toEqual({ summary: FILLED, recent: '' });
  });

  it('should not take a request-looking tail of a checkpoint for a pinned one when the marker is missing', () => {
    const text = `${renderCheckpoint(FILLED, '')}\n</current-request>`;
    expect(read(text).messages[0]?.checkpoint).toEqual({ summary: FILLED, recent: '' });
  });

  it('should cut a pinned request out by length, even when it holds the whole marker and close tag', () => {
    const inner = renderCheckpoint('inner', 'r', 'deep');
    const brief = `${inner}\n</current-request length="4">`;
    const { messages } = read(renderCheckpoint(FILLED, '', brief));
    expect(messages[0]?.checkpoint).toEqual({ summary: FILLED, recent: '', pinned: brief });
  });

  it('should read a frame that holds a request-looking block as frame, and a request of any length back whole', () => {
    const recent = renderCheckpoint('S', 'R', 'faked');
    const { messages } = read(renderCheckpoint(FILLED, recent, 'real'));
    expect(messages[0]?.checkpoint).toEqual({ summary: FILLED, recent, pinned: 'real' });
    expect(read(renderCheckpoint(FILLED, '', '')).messages[0]?.checkpoint).toEqual({
      summary: FILLED,
      recent: '',
      pinned: '',
    });
  });

  it('should not take a close tag whose length does not fit for a pinned request', () => {
    const text = `${renderCheckpoint(FILLED, '', 'BRIEF')}`.replace('length="5"', 'length="9999"');
    expect(read(text).messages[0]?.checkpoint).toEqual({ summary: FILLED, recent: '' });
    const wrong = `${renderCheckpoint(FILLED, '', 'BRIEF')}`.replace('length="5"', 'length="3"');
    expect(read(wrong).messages[0]?.checkpoint).toEqual({ summary: FILLED, recent: '' });
  });

  it('should render the same text it read, pinned request included', () => {
    const content = renderCheckpoint(FILLED, '[User]: hi', 'BRIEF');
    const { messages, origins } = read(content);
    expect(render(messages, origins)).toEqual([{ role: 'user', content }]);
  });

  it('should put a reminder joined to the checkpoint after the checkpoint text, not drop it', () => {
    const content = renderCheckpoint(FILLED, '', 'BRIEF');
    const { messages, origins } = read(content);
    const first = messages[0];
    if (first === undefined) throw new Error('expected a message');
    const reminded: Message = {
      ...first,
      parts: [...first.parts, { type: 'text', text: '<system-reminder>\nplan\n</system-reminder>', synthetic: true }],
    };
    const out: readonly ModelMessage[] = render([reminded], origins);
    expect(out).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: content },
          { type: 'text', text: '<system-reminder>\nplan\n</system-reminder>' },
        ],
      },
    ]);
  });
});

describe('the strict conversation through the contract', () => {
  const history: readonly ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image', mediaType: 'image/png', data: 'AAAA' },
      ],
    },
    {
      role: 'assistant',
      parts: [
        { type: 'text', text: 'on it' },
        { type: 'native', wire: 'anthropic', value: { thinking: 'x' } } as never,
        { type: 'tool-call', id: 'c1', name: 'read', input: { path: 'a' } },
        { type: 'tool-call', id: 'c2', name: 'read', input: { path: 'b' } },
        { type: 'tool-call', id: 'c3', name: 'read', input: { path: 'c' } },
        { type: 'tool-call', id: 'c4', name: 'read', input: { path: 'd' } },
      ],
    },
    { role: 'tool', callId: 'c1', text: 'fine' },
    { role: 'tool', callId: 'c2', text: 'boom', isError: true },
    { role: 'tool', callId: 'c3', text: '[Old tool result content cleared]' },
    { role: 'tool', callId: 'gone', text: 'answers nothing' },
  ];

  it('should read tool results into the call they answer, and send them back as the same messages', () => {
    const origins: Origins = new Map();
    const messages = ingest([], history, ids(), origins, 7);
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant']);
    expect(messages[0]?.parts[1]).toEqual({ type: 'text', text: '[image: image/png]' });
    const states = (messages[1]?.parts ?? []).flatMap(part => (part.type === 'tool' ? [part.state] : []));
    expect(states[0]).toEqual({ status: 'completed', output: 'fine' });
    expect(states[1]).toEqual({ status: 'error', error: 'boom' });
    expect(states[2]).toMatchObject({ status: 'completed', compactedAt: 7 });
    expect(states[3]).toEqual({ status: 'pending' });
    const out = render(messages, origins);
    expect(out[0]).toBe(history[0]);
    expect(out[1]).toBe(history[1]);
    expect(out.slice(2).map(message => (message.role === 'tool' ? message.callId : ''))).toEqual(['c1', 'c2', 'c3']);
    expect(startsWith([...out, { role: 'user', content: 'next' }], out)).toBe(true);
    expect(startsWith(out, [])).toBe(false);
  });

  it('should rebuild messages that have no original, and add reminders after an original user message', () => {
    const origins: Origins = new Map();
    const messages = ingest([], history, ids(), origins, 7);
    const [first, second] = messages;
    if (first === undefined || second === undefined) throw new Error('expected messages');
    const reminder = { type: 'text', text: '<system-reminder>r</system-reminder>', synthetic: true } as const;
    const bare = render(
      [
        { ...first, id: 'x', parts: [...first.parts, reminder] },
        { ...second, id: 'y' },
      ],
      origins,
    );
    expect(bare[0]).toEqual({
      role: 'user',
      content: 'look\n[image: image/png]\n<system-reminder>r</system-reminder>',
    });
    expect(bare[1]).toEqual({ role: 'assistant', parts: [{ type: 'text', text: 'on it' }] });
    const added = render([{ ...first, parts: [...first.parts, reminder] }], origins);
    expect(added[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'look' },
        { type: 'image', mediaType: 'image/png', data: 'AAAA' },
        { type: 'text', text: reminder.text },
      ],
    });
    const plain = new Map<string, ModelMessage>([['p', { role: 'user', content: 'hi' }]]);
    const text: Message = { id: 'p', role: 'user', agent: 'build', parts: [reminder] };
    expect(render([text], plain)[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'hi' },
        { type: 'text', text: reminder.text },
      ],
    });
  });
});
