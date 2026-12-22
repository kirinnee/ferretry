import { describe, expect, test } from 'bun:test';
import { readConversationRows, conversationEntries } from '../../../../app/chat/conversation-rows.ts';

const invented = (rows: readonly object[]) =>
  readConversationRows(rows.map((row, index) => ({ version: { epoch: 1, seq: index + 1 }, ...row })));
const at = '2026-12-20T18:00:00.000Z';
const source = { via: 'transcript', identity: '0123456789abcdef', offset: 100, length: 80 };

describe('conversation rows as the existing chat', () => {
  test('an app-only record attaches metadata without replacing the result or inventing an orphan output', () => {
    const app = { server: 'chart', tool: 'show', resourceUri: 'ui://chart/view', sha256: 'a'.repeat(64), bytes: 4 };
    const call = { id: 'call', kind: 'tool-call', text: '{"quarter":"Q3"}', tool: { id: 'c1', name: 'show' } };
    const result = { id: 'output', kind: 'tool-result', text: 'three bars', tool: { id: 'c1', name: 'show' } };
    const metadata = { id: 'app', kind: 'tool-result', tool: { id: 'c1', name: 'show' }, app };
    for (const updates of [
      [call, result, metadata],
      [call, metadata, result],
    ]) {
      const projected = conversationEntries(invented(updates)!);
      expect(projected[0]?.tools?.[0]?.result?.text).toBe('three bars');
      expect(projected[0]?.tools?.[0]?.app).toEqual(app);
    }
    const orphan = conversationEntries(invented([metadata])!)[0]?.tools?.[0];
    expect(orphan?.app).toEqual(app);
    expect(orphan?.result).toBeUndefined();
    const completed = conversationEntries(
      invented([call, { ...result, text: 'in_progress' }, { ...metadata, text: 'completed output' }])!,
    )[0]?.tools?.[0];
    expect(completed?.result?.text).toBe('completed output');
  });
  test('a sent card and each split tool group keep only their own source anchors', () => {
    const rows = invented([
      { id: 'read', kind: 'tool-call', text: '{}', tool: { id: 'read', name: 'Read' }, source },
      {
        id: 'send',
        kind: 'tool-call',
        text: JSON.stringify({ command: 'fy send velvet "Invented words"' }),
        tool: { id: 'send', name: 'Bash' },
        source: { ...source, offset: 200 },
      },
      {
        id: 'after',
        kind: 'tool-call',
        text: '{}',
        tool: { id: 'after', name: 'Read' },
        source: { ...source, offset: 300 },
      },
      {
        id: 'result',
        kind: 'tool-result',
        text: 'delivered',
        tool: { id: 'send', name: '' },
        source: { ...source, offset: 400 },
      },
    ])!;
    const entries = conversationEntries(rows);
    expect(entries.map(entry => [entry.offset, entry.alsoAt ?? [], entry.sourceIdentity, entry.version?.seq])).toEqual([
      [100, [], source.identity, 1],
      [200, [400], source.identity, 2],
      [300, [], source.identity, 3],
    ]);
    expect(entries[1]?.sent?.to).toBe('velvet');
  });
  test('every entry names the log records it stands for, so a search hit finds its row by id', () => {
    const rows = invented([
      { id: 'u1', kind: 'user', text: 'run it' },
      { id: 'c1', kind: 'tool-call', text: '{}', tool: { id: 't1', name: 'Bash' } },
      { id: 'x1', kind: 'tool-result', text: 'done', tool: { id: 't1', name: 'Bash' } },
      { id: 'c2', kind: 'tool-call', text: '{}', tool: { id: 't2', name: 'Read' } },
      { id: 'a1', kind: 'assistant-text', text: 'all done' },
    ])!;
    const entries = conversationEntries(rows);
    expect(entries.map(entry => entry.records)).toEqual([['u1'], ['c1', 'x1', 'c2'], ['a1']]);
    expect(entries.every(entry => entry.records?.includes(entry.id) || entry.tools !== undefined)).toBe(true);
  });

  test('retains durable identity, exact instant, source and repeated words', () => {
    const rows = invented([
      { id: 'u1', kind: 'user', text: 'same words', at, source },
      { id: 'u2', kind: 'user', text: 'same words', at, source: { ...source, offset: 180 } },
      { id: 'a1', kind: 'assistant-text', text: 'An invented reply.', at },
    ]);
    expect(rows).toBeDefined();
    const entries = conversationEntries(rows!);
    expect(entries.map(row => row.id)).toEqual(['u1', 'u2', 'a1']);
    expect(entries[0]).toMatchObject({ kind: 'user', text: 'same words', at: Date.parse(at), offset: 100 });
    expect(entries[2]).toMatchObject({ kind: 'assistant', text: 'An invented reply.' });
  });

  test('pairs results by tool id across text and keeps failed and latest result', () => {
    const rows = invented([
      {
        id: 'c1',
        kind: 'tool-call',
        text: '{"command":"invented-command"}',
        tool: { name: 'Bash', id: 'call1' },
        at,
        source,
      },
      { id: 'a1', kind: 'assistant-text', text: 'Checking the invented output.' },
      { id: 'r1', kind: 'tool-result', source, text: 'working', tool: { name: '', id: 'call1' } },
      {
        id: 'r2',
        kind: 'tool-result',
        source,
        text: 'invented failure',
        failed: true,
        tool: { name: '', id: 'call1' },
      },
    ])!;
    const entries = conversationEntries(rows);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.tools?.[0]).toMatchObject({
      key: 'c1',
      use: { name: 'Bash', input: { command: 'invented-command' } },
      result: { text: 'invented failure', isError: true },
    });
    expect(entries[0]?.tools?.[0]?.ts).toBe(at);
  });

  test('keeps a result with no loaded call as an orphan', () => {
    const entries = conversationEntries(
      invented([{ id: 'r1', kind: 'tool-result', text: 'invented output', tool: { name: '', id: 'missing' } }])!,
    );
    expect(entries[0]?.tools?.[0]).toMatchObject({
      key: 'r1',
      orphanResult: true,
      result: { text: 'invented output' },
    });
  });

  test('draws image-only messages and failed tool images from their source handle', () => {
    const entries = conversationEntries(
      invented([
        { id: 'u1', kind: 'user', source, images: ['image/png'] },
        { id: 'a1', kind: 'assistant-text', text: 'Invented picture.' },
      ])!,
    );
    expect(entries[0]).toMatchObject({
      kind: 'user',
      text: '',
      images: [{ handle: { recordOffset: 100, recordLength: 80, ordinal: 0 }, mediaType: 'image/png' }],
    });
  });

  test('keeps errors and in-place gaps, hides ordinary turn markers', () => {
    const entries = conversationEntries(
      invented([
        { id: 'e1', kind: 'error', text: 'Invented limit reached.' },
        { id: 'g1', kind: 'gap', reason: 'reconnect' },
        { id: 't1', kind: 'turn', text: 'end' },
        { id: 'a1', kind: 'assistant-text', text: 'Invented recovery.' },
      ])!,
    );
    expect(entries.map(row => row.id)).toEqual(['e1', 'g1', 'a1']);
    expect(entries[0]).toMatchObject({ kind: 'notice', alert: true, text: 'Invented limit reached.' });
    expect(entries[1]).toMatchObject({ kind: 'notice', alert: true });
  });

  test('one unreadable row is a gap in its place and the rest remains readable', () => {
    for (const value of [null, {}]) expect(readConversationRows(value)).toBeUndefined();
    const rows = invented([
      { id: 'a', kind: 'user', text: 'Invented before' },
      { id: 'bad', kind: 'unheard-of' },
      { id: 'b', kind: 'assistant-text', text: 'Invented after' },
    ])!;
    expect(rows.map(row => row.id)).toEqual(['a', 'bad', 'b']);
    expect(rows[1]).toMatchObject({ kind: 'gap', reason: 'unreadable', version: { epoch: 1, seq: 2 } });
    expect(conversationEntries(rows).map(row => row.text)).toEqual([
      'Invented before',
      'Some conversation records are missing (unreadable).',
      'Invented after',
    ]);
    expect(readConversationRows([])).toEqual([]);
  });
});
