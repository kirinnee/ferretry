import { describe, expect, it } from 'bun:test';
import { bytesOf, line, readPlaced as read } from './support.ts';

const AT = '2026-12-02T09:00:00.000Z';
const PNG = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };

describe('Claude transcript: the row contract', () => {
  it('every record carries the place of its line: where it starts in the file and its own bytes, never a path', () => {
    const first = line('user', { uuid: 'u1', message: { content: 'hi' } });
    const second = line('assistant', {
      uuid: 'a1',
      message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'héllo' }] },
    });
    const bytes = bytesOf(first, second);
    const start = new TextEncoder().encode(`${JSON.stringify(first)}\n`).length;
    const length = new TextEncoder().encode(JSON.stringify(second)).length;
    const out = read(bytes, { from: 1000 });
    expect<unknown>(out.records.map(record => [record.recordId, record.source])).toEqual([
      ['u1', { via: 'transcript', offset: 1000, length: new TextEncoder().encode(JSON.stringify(first)).length }],
      ['a1', { via: 'transcript', offset: 1000 + start, length }],
    ]);
  });

  it('a line with several records gives each the same place', () => {
    const out = read(
      bytesOf(
        line('assistant', {
          uuid: 'a',
          message: {
            content: [
              { type: 'text', text: 'one' },
              { type: 'tool_use', id: 't1', name: 'Bash', input: {} },
            ],
          },
        }),
      ),
    );
    expect<unknown>(new Set(out.records.map(record => JSON.stringify(record.source))).size).toBe(1);
    expect(out.records).toHaveLength(2);
  });

  it('a message with only a picture is a user row with no text and its media types, and still a proven send', () => {
    const out = read(bytesOf(line('user', { uuid: 'p1', message: { content: [PNG, PNG] } })));
    expect<unknown>(out.records).toMatchObject([{ recordId: 'p1', kind: 'user', images: ['image/png', 'image/png'] }]);
    expect(out.records[0]?.text).toBeUndefined();
    expect<unknown>(out.proofs).toEqual([{ key: 'p1', recordId: 'p1', via: 'transcript' }]);
  });

  it('words and a picture are one row; a picture of a type the chat does not paint is still counted, so the ordinals hold', () => {
    const odd = { type: 'image', source: { type: 'base64', media_type: 'application/x-weird', data: 'AA' } };
    const out = read(
      bytesOf(line('user', { uuid: 'p2', message: { content: [{ type: 'text', text: 'look' }, odd, PNG] } })),
    );
    expect<unknown>(out.records).toMatchObject([
      { kind: 'user', text: 'look', images: ['image/unknown', 'image/png'] },
    ]);
  });

  it('a tool result holds the pictures of its own blocks, and is failed when the harness says it is an error', () => {
    const out = read(
      bytesOf(
        line('user', {
          uuid: 'r1',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'no' }, PNG] },
              { type: 'tool_result', tool_use_id: 't2', content: 'fine' },
            ],
          },
        }),
      ),
    );
    expect<unknown>(out.records).toMatchObject([
      { kind: 'tool-result', text: 'no', failed: true, images: ['image/png'] },
      { kind: 'tool-result', text: 'fine' },
    ]);
    expect(out.records[1]?.failed).toBeUndefined();
    expect(out.records[1]?.images).toBeUndefined();
  });

  it('a local slash command and its output are notes by the command: no proof, no turn change', () => {
    const out = read(
      bytesOf(
        line('user', {
          uuid: 'c1',
          message: {
            content:
              '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>',
          },
        }),
        line('user', {
          uuid: 'c2',
          message: { content: '<local-command-stdout>Set model to opus</local-command-stdout>' },
        }),
        line('user', {
          uuid: 'c3',
          message: { content: '<local-command-stderr>Error: unknown</local-command-stderr>' },
        }),
        line('user', { uuid: 'c4', message: { content: '<local-command-stdout></local-command-stdout>' } }),
      ),
    );
    expect<unknown>(
      out.records.map(record => [record.recordId, record.kind, record.by, record.text, record.at]),
    ).toEqual([
      ['c1', 'note', 'command', '/model opus', AT],
      ['c2', 'note', 'command', 'Set model to opus', AT],
      ['c3', 'note', 'command', 'Error: unknown', AT],
    ]);
    expect<unknown>([out.proofs, out.registers]).toEqual([[], []]);
  });

  it('a background task’s completion notice is a note by the harness, and the person’s own words are not one', () => {
    const out = read(
      bytesOf(
        line('user', {
          uuid: 'k1',
          isMeta: true,
          origin: { kind: 'task-notification' },
          message: { content: '<task-notification>Task build finished</task-notification>' },
        }),
        line('user', { uuid: 'k2', isMeta: true, origin: { kind: 'system' }, message: { content: 'a reminder' } }),
      ),
    );
    expect<unknown>(out.records.map(record => [record.recordId, record.kind, record.by, record.text])).toEqual([
      ['k1', 'note', 'harness', '<task-notification>Task build finished</task-notification>'],
      ['k2', 'note', 'harness', 'a reminder'],
    ]);
    expect<unknown>(out.proofs).toEqual([]);
  });
});

describe('Claude transcript: a send proof comes with its record (the runtime stamps `sent` from the same batch)', () => {
  it('a typed message, a channel message and a drained queued prompt each give their proof beside their own record', () => {
    const out = read(
      bytesOf(
        line('user', { uuid: 'u1', message: { content: 'typed' } }),
        line('user', {
          uuid: 'u2',
          origin: { kind: 'channel', server: 'ferretry' },
          message: { content: '<channel source="ferretry" send_id="s-9">\nvia channel\n</channel>' },
        }),
        line('attachment', {
          uuid: 'q1',
          attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'queued' },
        }),
      ),
    );
    expect<unknown>(out.proofs.map(proof => [proof.key, out.records.some(r => r.recordId === proof.recordId)])).toEqual(
      [
        ['u1', true],
        ['s-9', true],
        ['q1', true],
      ],
    );
  });
});

describe('Claude transcript: what the harness injects into the user channel is a note, never the person’s', () => {
  const injected: readonly [string, Record<string, unknown>][] = [
    ['isMeta (a skill’s body)', { isMeta: true }],
    ['isVisibleInTranscriptOnly', { isVisibleInTranscriptOnly: true }],
    ['isCompactSummary', { isCompactSummary: true }],
    ['a background task notice', { origin: { kind: 'task-notification' } }],
    ['a system reminder origin', { origin: { kind: 'system-reminder' } }],
  ];
  for (const [name, flags] of injected)
    it(`${name}: one note by the harness with its words, no proof, no user row`, () => {
      const out = read(
        bytesOf(
          line('user', { uuid: 'inj1', message: { content: 'Invented injected words for the demo.' }, ...flags }),
        ),
      );
      expect<unknown>(out.records).toMatchObject([
        { recordId: 'inj1', kind: 'note', by: 'harness', text: 'Invented injected words for the demo.' },
      ]);
      expect<unknown>(out.proofs).toEqual([]);
      expect(out.records.some(record => record.kind === 'user')).toBe(false);
    });

  it('the person’s own words and Ferretry’s channel are still the person’s', () => {
    const out = read(
      bytesOf(
        line('user', { uuid: 'p1', message: { content: 'typed by a person' } }),
        line('user', { uuid: 'p2', origin: { kind: 'human' }, message: { content: 'human origin' } }),
      ),
    );
    expect(out.records.map(record => record.kind)).toEqual(['user', 'user']);
  });
});
