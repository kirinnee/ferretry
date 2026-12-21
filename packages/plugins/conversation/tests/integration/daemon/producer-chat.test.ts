/** The real shipped producers, row projection and chat history agree on invented visible conversations. */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Translator, UnifiedRecord } from '@ferretry/core-ferrets/contract';
import { claudeTailImplementation } from '../../../../claude-code/tail/index.ts';
import { codexTailImplementation } from '../../../../codex/tail/index.ts';
import { copilotTailImplementation } from '../../../../copilot/tail/index.ts';
import { createOpenCodeTranslator, type OpenCodeRow } from '../../../../opencode/tail/index.ts';
import { acpTailImplementation, ferretryAcpTailImplementation } from '../../../../acp/tail/index.ts';
import { ConversationHistory } from '../../../app/chat/conversation-history.ts';
import { conversationEntries, type ChatLogRow } from '../../../app/chat/conversation-rows.ts';
import { rowOf } from '../../../daemon/lib/tail/rows.ts';

const file = (name: string): string => readFileSync(resolve(import.meta.dir, '../../../../', name), 'utf8');
const transcript = (translator: Translator, name: string): readonly UnifiedRecord[] =>
  translator.translate({
    input: {
      source: 'transcript',
      bytes: new TextEncoder().encode(file(name)),
      from: 0,
      file: '/invented/conversation.jsonl',
    },
  }).records;

interface Story {
  readonly name: string;
  readonly records: () => readonly UnifiedRecord[];
  /** Frozen visible words from the invented fixture, independent of the new projection. */
  readonly messages: readonly string[];
  readonly results: readonly string[];
  readonly app?: boolean;
}
const acpRecords = [
  { v: 1, at: '2026-05-01T10:00:00.000Z', kind: 'user', text: 'Plant the oak.' },
  { v: 1, at: '2026-05-01T10:00:01.000Z', kind: 'assistant', text: 'Reading soil.', seq: 1 },
  {
    v: 1,
    at: '2026-05-01T10:00:02.000Z',
    kind: 'tool',
    id: 'c1',
    title: 'Read soil',
    tool: 'read',
    input: '{"depth":2}',
    status: 'pending',
    seq: 2,
  },
  {
    v: 1,
    at: '2026-05-01T10:00:03.000Z',
    kind: 'tool-update',
    id: 'c1',
    status: 'completed',
    output: 'Invented loam.',
    seq: 3,
  },
  {
    v: 1,
    at: '2026-05-01T10:00:03.000Z',
    kind: 'app',
    id: 'c1',
    app: { server: 'soil', tool: 'read', resourceUri: 'ui://soil/card', sha256: 'a'.repeat(64), bytes: 4 },
    seq: 3,
  },
  { v: 1, at: '2026-05-01T10:00:04.000Z', kind: 'assistant', text: 'The oak is planted.', seq: 4 },
];
const acp = (own: boolean) =>
  (own ? ferretryAcpTailImplementation : acpTailImplementation).translator.translate({
    input: {
      source: 'transcript',
      from: 0,
      file: '/invented/acp.jsonl',
      bytes: new TextEncoder().encode(
        `${acpRecords.map(record => JSON.stringify({ format: 1, ...record })).join('\n')}\n`,
      ),
    },
  }).records;

/** The recorded database change format is converted to the reader port's input, never into conversation records. */
const openCode = (): readonly UnifiedRecord[] => {
  const captures = file('opencode/tests/fixtures/tail/opencode-2.4.5/tool-turn.jsonl')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  const rows: OpenCodeRow[] = captures.map(capture => {
    if (capture.table === 'msg')
      return {
        table: 'message',
        id: capture.id,
        type: capture.type,
        timeUpdated: capture.time_updated,
        data: capture.data,
      };
    if (capture.table === 'part') {
      const [messageId, ordinal] = capture.id.split('#');
      return {
        table: 'part',
        messageId,
        ordinal: Number(ordinal),
        type: capture.type,
        callId: capture.call_id,
        timeUpdated: capture.time_updated,
        data: capture.data,
      };
    }
    return {
      table: 'session',
      timeBusy: capture.busy,
      timeIdle: capture.idle,
      idleOutcome: capture.outcome,
      timeUpdated: capture.time_updated,
    };
  });
  return createOpenCodeTranslator().translate({ input: { source: 'protocol', events: rows } }).records;
};
const stories: readonly Story[] = [
  {
    name: 'Claude Code',
    records: () =>
      transcript(claudeTailImplementation.translator, 'claude-code/tests/fixtures/tail/claude-2.1.327/tool-turn.jsonl'),
    messages: ['List the demo folder.', 'The folder holds alpha and beta.'],
    results: ['alpha.txt\nbeta.txt'],
  },
  {
    name: 'Codex',
    records: () =>
      transcript(codexTailImplementation.translator, 'codex/tests/fixtures/tail/codex-0.170.0/tool-turn.jsonl'),
    messages: ['List the demo folder.', 'Looking at the folder.', 'The folder holds alpha and beta.'],
    results: ['alpha.txt\nbeta.txt', 'Added demo.txt'],
  },
  {
    name: 'Copilot',
    records: () =>
      transcript(copilotTailImplementation.translator, 'copilot/tests/fixtures/tail/copilot-1.0.121/tool-turn.jsonl'),
    messages: ['List the demo folder.', 'I will list it.', 'Two files.'],
    results: ['one.txt two.txt'],
  },
  {
    name: 'OpenCode',
    records: openCode,
    messages: ['[S2] go', 'Let me look. ', 'The file says: invented words only.'],
    results: ['Read file /demo/demo.txt, lines 1-1\n1: invented words only'],
  },
  ...['Kiro', 'Antigravity', 'dsh', 'OpenCode ACP', 'Copilot ACP', 'Ferretry Free', 'Ferretry Strict'].map(name => ({
    name,
    records: () => acp(name.startsWith('Ferretry')),
    app: name.startsWith('Ferretry'),
    messages: ['Plant the oak.', 'Reading soil.', 'The oak is planted.'],
    results: ['Invented loam.'],
  })),
];
for (const story of stories)
  for (const path of ['live', 'scroll-back'] as const)
    test(`${story.name}: producer to ${path} keeps the visible words and tool result`, async () => {
      const records = story.records();
      const rows = records.map(
        (record, seq) => rowOf({ ...record, version: { epoch: 1, seq: seq + 1 } }) as ChatLogRow,
      );
      const head = { epoch: 1, seq: rows.length };
      const history = new ConversationHistory({
        page: async () => ({ rows: rows.slice(0, -1), next: null, below: 'start', head }),
      });
      const accept = (value: readonly ChatLogRow[], more: boolean) =>
        history.accept({
          id: 'conversation:invented',
          generation: 0,
          status: 'live',
          value: [...value],
          version: head,
          asOf: 0,
          more,
          gaps: [],
        });
      if (path === 'scroll-back') {
        accept(rows.slice(-1), true);
        await history.loadOlder();
      } else {
        accept(rows.slice(0, 1), false);
        accept(rows, false);
      }
      const entries = conversationEntries(history.get().rows);
      expect(
        entries.filter(entry => entry.kind === 'user' || entry.kind === 'assistant').map(entry => entry.text),
      ).toEqual([...story.messages]);
      const calls = entries.flatMap(entry => entry.tools ?? []);
      expect(calls.map(call => call.result?.text)).toEqual([...story.results]);
      expect(calls.every(call => call.orphanResult !== true)).toBe(true);
      if (story.app !== undefined) expect(calls.some(call => call.app !== undefined)).toBe(story.app);
      expect(new Set(history.get().rows.map(row => row.id)).size).toBe(rows.length);
    });
