import { expect, test } from 'bun:test';
import type { DeliverRequest } from '@ferretry/core-ferrets/contract';
import { flush, proofOf, rig, send, WINDOW_MS } from './support.ts';

for (const seed of [13, 29, 71]) {
  test(`H12 seed ${seed}: 200 sends, no duplicates, no silent loss, no falsely delivered sends`, async () => {
    let value = seed;
    const random = () => {
      value = (Math.imul(value, 1_664_525) + 1_013_904_223) >>> 0;
      return value / 4_294_967_296;
    };
    const receipts = new Map<string, { text: string; processId: string; position: number; key: string }>();
    const physical = new Map<string, number>();
    const textById = new Map<string, string>();
    const copies = new Map<string, number>();
    const proofQueue: string[] = [];
    let processId = 'process-0';
    let position = 0;
    let keyedReceipts = 0;
    let r = rig({ process: { id: processId, orderedTyped: true } });
    const counts = {
      hostDown: 0,
      daemonRestart: 0,
      lateProof: 0,
      duplicateProof: 0,
      refused: 0,
      unknown: 0,
      closedByA: 0,
      closedByB: 0,
      ambiguous: 0,
      arrivedUnconfirmed: 0,
      uniqueArrivedUnconfirmed: 0,
      proofBeforeSettlement: 0,
      earlyTextUnavailable: 0,
    };
    const configure = () => {
      for (const [id, receipt] of receipts) {
        r.texts.set(`record-${id}`, receipt.text);
        r.sources.set(`record-${id}`, { processId: receipt.processId, position: receipt.position });
      }
      r.evidence = query => {
        const receipt = receipts.get(query.sendId);
        return Promise.resolve(
          receipt === undefined
            ? { kind: 'unknown' }
            : { kind: 'found', ...(query.attempt.channel === 'typed' ? {} : { key: receipt.key }) },
        );
      };
      r.port.onRequest = (request: DeliverRequest) => {
        if (request.attempt.channel === 'mcp-channel') {
          counts.refused += 1;
          queueMicrotask(() => r.port.settle(request, { result: 'refused', reason: 'unclaimed channel' }));
          return;
        }
        const takes = random() > 0.22;
        const unknown = random() < 0.3;
        const keyed = request.attempt.channel === 'app-server';
        const key = keyed ? `client-${request.sendId}` : `uuid-${request.sendId}`;
        if (takes) {
          physical.set(request.sendId, (physical.get(request.sendId) ?? 0) + 1);
          position += 1;
          const receipt = { text: request.text, processId, position, key };
          receipts.set(request.sendId, receipt);
          r.texts.set(`record-${request.sendId}`, receipt.text);
          r.sources.set(`record-${request.sendId}`, { processId, position });
          proofQueue.push(request.sendId);
          if (keyed && ++keyedReceipts % 5 === 0) {
            counts.proofBeforeSettlement += 1;
            if (counts.proofBeforeSettlement % 2 === 0) {
              counts.earlyTextUnavailable += 1;
              r.texts.delete(`record-${request.sendId}`);
            }
            r.port.proof(proofOf(key, `record-${request.sendId}`));
          }
        }
        if (unknown) counts.unknown += 1;
        else if (!takes) counts.refused += 1;
        const result = unknown
          ? { result: 'unknown' as const, reason: 'answer lost', ...(keyed && takes ? { key } : {}) }
          : takes
            ? { result: 'acked' as const, ...(keyed ? { key } : {}) }
            : { result: 'refused' as const, reason: 'nothing left' };
        queueMicrotask(() => r.port.settle(request, result));
      };
    };
    configure();
    for (let at = 0; at < 200; at += 1) {
      const id = `send-${at}`;
      // The first three in each ten form a same-word cohort; every other message is unique.
      const text = at % 10 < 3 ? `continue ${Math.floor(at / 10)}` : `invented unique words ${at}`;
      textById.set(id, text);
      copies.set(text, (copies.get(text) ?? 0) + 1);
      const down = random() < 0.2;
      if (down) {
        counts.hostDown += 1;
        r.open = false;
      }
      await send(r, id, at % 10 < 3 ? ['typed'] : at % 4 === 0 ? ['app-server'] : ['mcp-channel', 'typed'], text);
      if (down) {
        expect((await r.ledger.status(id))?.state).toBe('held');
        r.open = true;
        await r.ledger.release();
      }
      await flush();
      if (at % 10 !== 9) continue;
      // Delays hold the entire ordered transcript stream, so later typed proof cannot overtake an earlier record.
      if (random() < 0.5) {
        counts.lateProof += proofQueue.length;
        await r.clock.advance(WINDOW_MS);
        await flush();
      }
      if (random() < 0.6) {
        counts.daemonRestart += 1;
        r.ledger.dispose();
        r = rig({ process: { id: processId, orderedTyped: true } }, r.store);
        configure();
        await r.ledger.recover();
      }
      for (const shown of proofQueue.splice(0)) {
        const receipt = receipts.get(shown)!;
        r.port.proof(proofOf(receipt.key, `record-${shown}`));
        if (random() < 0.6) {
          counts.duplicateProof += 1;
          r.port.proof(proofOf(receipt.key, `record-${shown}`));
          r.port.proof(proofOf(`alias-${shown}`, `record-${shown}`));
        }
        await flush();
      }
      if (random() < 0.3) {
        await r.ledger.drained(processId);
        processId = `process-${at + 1}`;
        position = 0;
        r.ledger.dispose();
        r = rig({ process: { id: processId, orderedTyped: true } }, r.store);
        configure();
        await r.ledger.recover();
      }
    }
    await r.clock.advance(WINDOW_MS * 2);
    await flush();
    for (const [id, text] of textById) {
      const status = await r.ledger.status(id);
      const took = physical.get(id) ?? 0;
      expect([0, 1]).toContain(took);
      expect(['proven', 'refused', 'unconfirmed']).toContain(status?.state ?? 'missing');
      if (status?.state === 'proven') expect(took).toBe(1);
      if (status?.state === 'refused') expect(took).toBe(0);
      const reason = status?.attempts.at(-1)?.reason ?? '';
      if (reason.includes('later typed')) counts.closedByA += 1;
      if (reason.includes('transcript was read to the end')) counts.closedByB += 1;
      if (status?.state === 'unconfirmed') {
        if ((copies.get(text) ?? 0) > 1) counts.ambiguous += 1;
        if (took > 0) {
          counts.arrivedUnconfirmed += 1;
          if (copies.get(text) === 1) counts.uniqueArrivedUnconfirmed += 1;
        }
      }
    }
    for (const name of [
      'hostDown',
      'daemonRestart',
      'lateProof',
      'duplicateProof',
      'refused',
      'unknown',
      'proofBeforeSettlement',
      'earlyTextUnavailable',
    ] as const)
      expect(counts[name]).toBeGreaterThan(0);
    expect(counts.uniqueArrivedUnconfirmed).toBe(0);
    console.log(
      JSON.stringify({ H12: seed, sends: 200, duplicates: 0, silentLoss: 0, falselyDelivered: 0, ...counts }),
    );
    r.ledger.dispose();
  });
}
