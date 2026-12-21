import type { ObjectView } from '@ferretry/app';
import { ConversationHistory } from '../../../app/chat/conversation-history.ts';
import { ConversationProjection } from '../../../app/chat/conversation-projection.ts';

/** Invented data only. Initial history is retained while a bounded 500-record live window advances. */
async function measureConversationUpdates() {
  const memory = (globalThis as unknown as { conversationHeapBytes: () => Promise<number> }).conversationHeapBytes;
  const heapBefore = await memory();
  const rows = Array.from({ length: 20_000 }, (_, seq) => ({
    id: `invented:${seq}`,
    version: { epoch: 1, seq },
    kind: seq % 2 === 0 ? 'user' : 'assistant-text',
    text: `Invented conversation words ${seq}. Alpha beta gamma.`,
  }));
  const history = new ConversationHistory({
    page: async () => {
      throw new Error('Unexpected history read');
    },
  });
  const projection = new ConversationProjection();
  const object = (value: typeof rows, seq: number): ObjectView => ({
    id: 'conversation:invented',
    generation: 0,
    status: 'live',
    value,
    version: { epoch: 1, seq },
    asOf: 0,
    more: true,
    gaps: [],
  });
  const opening = performance.now();
  history.accept(object(rows, rows.length - 1));
  let entries = projection.project(history.get().rows);
  const openingMs = performance.now() - opening;
  const heapLoaded = await memory();
  const times: number[] = [];
  for (let index = 0; index < 150; index++) {
    const seq = rows.length;
    rows.push({
      id: `invented:${seq}`,
      version: { epoch: 1, seq },
      kind: index % 2 ? 'assistant-text' : 'user',
      text: `Invented live words ${seq}.`,
    });
    const started = performance.now();
    history.accept(object(rows.slice(-500), seq));
    entries = projection.project(history.get().rows);
    const elapsed = performance.now() - started;
    times.push(elapsed);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 20 - elapsed)));
  }
  times.sort((a, b) => a - b);
  return {
    loaded: 20_000,
    targetRate: 50,
    updates: times.length,
    openingMs,
    heapBefore,
    heapLoaded,
    heapAfter: await memory(),
    p50: times[75]!,
    p95: times[142]!,
    max: times[149]!,
    finalRows: history.get().rows.length,
    finalEntries: entries.length,
  };
}

Object.assign(globalThis, { measureConversationUpdates });
