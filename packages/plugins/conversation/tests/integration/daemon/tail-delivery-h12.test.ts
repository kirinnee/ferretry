import { expect, test } from 'bun:test';
import { tailDeliveryWorld } from '../../support/tail-delivery-world.ts';

for (const seed of [13, 29, 71])
  test(`composed H12 seed ${seed}: real Main, attempt store, send root, physical M7 and restart`, async () => {
    const w = tailDeliveryWorld();
    let value = seed;
    const random = () => {
      value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
      return value / 4294967296;
    };
    const shown: string[] = [];
    const counters = { restarts: 0, hostLoss: 0, refused: 0, unknown: 0, late: 0, duplicateProof: 0, repeated: 0 };
    try {
      for (let index = 0; index < 200; index += 1) {
        const sendId = `invented-${seed}-${index}`;
        const typed = index % 4 === 0;
        const refuse = !typed && random() < 0.12;
        const unknown = !typed && !refuse && random() < 0.18;
        const dropAck = !refuse && random() < 0.08;
        const held = random() < 0.1;
        counters.refused += Number(refuse);
        counters.unknown += Number(unknown);
        await w.submit(sendId, index % 10 < 3 ? 'Invented equal words.' : `Invented distinct words ${index}.`, {
          typed,
          refuse,
          unknown,
          dropAck,
          missingIdentity: held,
        });
        if (held) {
          counters.hostLoss += 1;
          w.host(false);
          await w.drain();
          await w.clock.advance(3000);
          await w.drain();
          w.host(true);
          w.restoreIdentity();
          await w.clock.advance(1000);
        }
        await w.drain();
        const request = w.requests.find(request => request.sendId === sendId);
        if (request !== undefined) {
          await w.repeatPhysical(request);
          counters.repeated += 1;
        }
        if (random() < 0.12) {
          await w.restart();
          counters.restarts += 1;
          if (request !== undefined) {
            await w.repeatPhysical(request);
            counters.repeated += 1;
          }
        }
        if (!refuse) {
          shown.push(sendId);
          if (random() < 0.4) counters.late += 1;
          else {
            const duplicate = random() < 0.4;
            counters.duplicateProof += Number(duplicate);
            for (const pending of shown.splice(0)) await w.show(pending, duplicate);
          }
        }
        await w.clock.advance(1);
        await w.drain();
      }
      for (const pending of shown) await w.show(pending, true);
      await w.clock.advance(30000);
      await w.drain();
      await w.restart();
      await w.drain();
      const rows = await w.rows();
      expect(rows).toHaveLength(200);
      let duplicate = 0,
        falseDelivered = 0,
        silent = 0,
        arrivedUnconfirmed = 0;
      for (const row of rows) {
        const count = w.physical.get(row.sendId) ?? 0;
        if (count > 1) duplicate += 1;
        if (count === 1 && row.fate === 'unaccounted') arrivedUnconfirmed += 1;
        if (['accepted', 'queued'].includes(row.fate)) silent += 1;
        if (row.fate === 'delivered') {
          const own = w.receipts.get(row.sendId);
          if (count !== 1 || own?.record.recordId !== row.evidence?.key) falseDelivered += 1;
        }
        if (row.fate === 'timed_out') expect(count).toBe(0);
      }
      if (duplicate + falseDelivered + silent > 0)
        console.log(
          JSON.stringify({
            kind: 'H12-diagnostic',
            seed,
            rows: rows
              .filter(
                row =>
                  (w.physical.get(row.sendId) ?? 0) > 1 ||
                  ['accepted', 'queued'].includes(row.fate) ||
                  (row.fate === 'delivered' && w.receipts.get(row.sendId)?.record.recordId !== row.evidence?.key),
              )
              .slice(0, 12)
              .map(row => ({
                id: row.sendId,
                owner: row.owner,
                fate: row.fate,
                path: row.path,
                untyped: row.untyped,
                physical: w.physical.get(row.sendId) ?? 0,
                evidence: row.evidence?.key,
                receipt: w.receipts.get(row.sendId)?.record.recordId,
                requests: w.requests.filter(request => request.sendId === row.sendId).length,
                events: w.physicalEvents.filter(event => event.sendId === row.sendId),
              })),
          }),
        );
      expect({ duplicate, falseDelivered, silent }).toEqual({ duplicate: 0, falseDelivered: 0, silent: 0 });
      expect(counters.restarts).toBeGreaterThan(0);
      expect(counters.hostLoss).toBeGreaterThan(0);
      expect(counters.refused).toBeGreaterThan(0);
      expect(counters.unknown).toBeGreaterThan(0);
      expect(counters.duplicateProof).toBeGreaterThan(0);
      expect(counters.late).toBeGreaterThan(0);
      console.log(
        JSON.stringify({
          kind: 'composed-H12',
          seed,
          sends: 200,
          ...counters,
          duplicate,
          falseDelivered,
          silent,
          arrivedUnconfirmed,
        }),
      );
    } finally {
      await w.stop();
    }
  }, 120000);
