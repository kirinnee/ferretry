import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fixedClock } from '@ferretry/kernel/testing';
import { buildReading } from '../../../daemon/reading.ts';
import { ClaudeTranscriptParser } from '../../../daemon/reader/lib/transcript/claude.ts';
import { memoryStatePort } from '../../support/state.ts';
import { CONVERSATION_STATE } from '../../../contract/index.ts';

test('strict public transcriptEvents refuses a parser gap while the ordinary read keeps its default', async () => {
  const good = JSON.stringify({
    type: 'assistant',
    uuid: 'record-1',
    timestamp: '2026-12-20T01:00:00Z',
    message: { id: 'message-1', role: 'assistant', content: [{ type: 'text', text: 'working' }] },
  });
  const bytes = new TextEncoder().encode(good + '\n{broken-json}\n' + good.replace('record-1', 'record-2') + '\n');
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f'), harness: 'claude', state: 'working' });
  Object.assign(ferrets, {
    harness: async () => ({
      transcriptBytes: async () => ({
        format: 'claude',
        file: 'checked-file',
        size: bytes.length,
        mtimeMs: 1,
        read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
        stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
        close: async () => {},
      }),
    }),
  });
  const kernel = {
    state: memoryStatePort(CONVERSATION_STATE),
    clock: fixedClock('2026-12-20T01:00:00Z'),
    config: { file: () => undefined },
    redaction: { read: async (fn: any) => await fn({ text: (s: string) => s }) },
    log: { warn: () => {} },
  } as never;
  const reading = buildReading({
    kernel,
    ferrets,
    asks: {} as never,
    onKept: () => {},
    parsers: () => [new ClaudeTranscriptParser()],
  });
  try {
    const ordinary = await reading.api.transcriptEvents(ferretId('f'), { limit: 200 });
    expect(ordinary.ok).toBe(true);
    const strict = await reading.api.transcriptEvents(ferretId('f'), { limit: 200, strict: true } as never);
    expect(strict).toMatchObject({ ok: false, error: { code: 'transcript_unreadable' } });
  } finally {
    reading.stop();
  }
});
