import type { BusRequestId, BusResult } from '@ferretry/kernel/contract/bus';
import type { TailMirror } from '../../../../core/ferrets/tail/lib/mirror.ts';

const okay = (value: unknown): BusResult<unknown> => ({ ok: true, value }) as never;

let ids = 0;
/** A request id nobody has used: the mirror asks for a fresh one per call. */
export const nextRequestId = (): BusRequestId => `c${++ids}` as BusRequestId;

/**
 * The Tail host as the mirror sees it over its link: one log of `head[ferret]` rows (`r1`…), what it answers to a resume, an
 * attach, a detach and a read, and no live stream (the stream is a doorbell; the log is what the mirror reads from). A test moves
 * `head` to say the ferret wrote more, and `calls` says what the mirror asked, in order.
 */
export function tailHostPeer(head: Record<string, number>) {
  const calls: string[] = [];
  const wire = (seq: number) => ({
    recordId: `r${seq}`,
    epoch: 1,
    seq,
    kind: 'assistant-text',
    text: `words ${seq}`,
  });
  const answers: Record<string, (body: unknown) => BusResult<unknown>> = {
    'tails.resume': () => okay({ boot: 'b', ferrets: [] }),
    'tails.attach': body => okay({ epoch: 1, seq: head[(body as { ferretId: string }).ferretId] ?? 0 }),
    'tails.detach': body => okay({ head: { epoch: 1, seq: head[(body as { ferretId: string }).ferretId] ?? 0 } }),
    'tails.read': body => {
      const { ferretId, after } = body as { ferretId: string; after: number };
      const top = head[ferretId] ?? 0;
      return okay({
        records: Array.from({ length: Math.max(0, top - after) }, (_, i) => wire(after + 1 + i)),
        gapBefore: false,
      });
    },
  };
  // A search: the rows of one ferret that say the words, newest first, 50 at most; `more` is where the next look starts.
  answers['tails.search'] = body => {
    const { ferretId, query, before } = body as { ferretId: string; query: string; before: { seq: number } | null };
    const top = Math.min(head[ferretId] ?? 0, before === null ? Number.MAX_SAFE_INTEGER : before.seq - 1);
    const hits: number[] = [];
    for (let seq = top; seq >= 1 && hits.length < 50; seq -= 1)
      if (`words ${seq}`.toLowerCase().includes(query.toLowerCase())) hits.push(seq);
    const last = hits.at(-1);
    return okay({
      records: hits.map(wire),
      more: hits.length === 50 && last !== undefined && last > 1 ? { epoch: 1, seq: last } : null,
      scanned: top,
    });
  };
  // Around one record by its id (`r<seq>`), with the neighbours asked for.
  answers['tails.around'] = body => {
    const { ferretId, recordId, before, after } = body as {
      ferretId: string;
      recordId: string;
      before: number;
      after: number;
    };
    const top = head[ferretId] ?? 0;
    const seq = Number(/^r(\d+)$/u.exec(recordId)?.[1] ?? 0);
    if (seq < 1 || seq > top)
      return okay({ records: [], hit: null, below: 'start', above: 'head', head: { epoch: 1, seq: top } });
    const low = Math.max(1, seq - before);
    const high = Math.min(top, seq + after);
    return okay({
      records: Array.from({ length: high - low + 1 }, (_, i) => wire(low + i)),
      hit: recordId,
      below: low > 1 ? 'more' : 'start',
      above: high < top ? 'more' : 'head',
      head: { epoch: 1, seq: top },
    });
  };
  const peer = {
    call: async (_id: unknown, method: string, body: unknown) => {
      calls.push(method);
      await Promise.resolve();
      return (answers[method] ?? (() => okay(null)))(body);
    },
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: () => () => undefined,
  } as unknown as Parameters<TailMirror['link']>[0];
  return { peer, calls, head };
}
