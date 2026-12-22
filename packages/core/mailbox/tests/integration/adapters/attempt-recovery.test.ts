import { expect, test } from 'bun:test';
import type { AttemptSettled, DeliverRequest, SendPort, SendProof } from '@ferretry/core-ferrets/contract';
import { fixedClock, MemoryStateFolder } from '@ferretry/kernel/testing';
import { KeyedSerialExecutor } from '../../../contract/index.ts';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStateStore } from '../../../daemon/adapters/attempt-store.ts';
import { AttemptLedger } from '../../../daemon/lib/attempts/ledger.ts';

/** The nightly run (FY_TEST_FULL=1) drives the full counts; the blocking run keeps every promise on fewer. */
const FULL = process.env.FY_TEST_FULL === '1';
const FOREIGN = FULL ? 1_000 : 200;
const SENDS = FULL ? 300 : 60;

const flush = async () => {
  for (let at = 0; at < 8; at += 1) await new Promise<void>(resolve => setImmediate(resolve));
};
const world = (store: AttemptStateStore, gateOpen = true) => {
  const requests: DeliverRequest[] = [];
  const answers = new Set<(answer: AttemptSettled) => void>();
  const proofs = new Set<(proof: SendProof) => void>();
  const texts = new Map<string, string>();
  const clock = fixedClock();
  let textReads = 0;
  const port: SendPort = {
    deliver: async request => {
      requests.push(request);
    },
    onSettled: listener => {
      answers.add(listener);
      return () => {
        answers.delete(listener);
      };
    },
    onProof: listener => {
      proofs.add(listener);
      return () => {
        proofs.delete(listener);
      };
    },
  };
  const ledger = new AttemptLedger({
    port,
    store,
    clock,
    serial: new KeyedSerialExecutor(),
    evidence: { look: async () => ({ kind: 'unknown' }) },
    texts: {
      textOf: id => {
        textReads += 1;
        return texts.get(id);
      },
    },
    gate: { open: () => gateOpen },
    proofWindowMs: 60_000,
  });
  return {
    ledger,
    requests,
    texts,
    clock,
    textReads: () => textReads,
    settle: (answer: AttemptSettled) => {
      for (const listener of answers) listener(answer);
    },
    proof: (proof: SendProof) => {
      for (const listener of proofs) listener(proof);
    },
  };
};

test('two ferrets recover and release only their own held send after a daemon restart', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([AttemptsFile]);
  const firstA = world(await AttemptStateStore.open(state, 'ferret-a'), false);
  const firstB = world(await AttemptStateStore.open(state, 'ferret-b'), false);
  await firstA.ledger.send({ sendId: 'send-a', text: 'invented first words', order: ['typed'] });
  await firstB.ledger.send({ sendId: 'send-b', text: 'invented second words', order: ['typed'] });
  firstA.ledger.dispose();
  firstB.ledger.dispose();
  const a = world(await AttemptStateStore.open(state, 'ferret-a'));
  const b = world(await AttemptStateStore.open(state, 'ferret-b'));
  await a.ledger.recover();
  await b.ledger.recover();
  await a.ledger.release();
  await b.ledger.release();
  expect(a.requests.map(request => request.sendId)).toEqual(['send-a']);
  expect(b.requests.map(request => request.sendId)).toEqual(['send-b']);
  expect(folder.raw(AttemptsFile, 'ferret-a')).not.toContain('send-b');
  expect(folder.raw(AttemptsFile, 'ferret-b')).not.toContain('send-a');
  a.ledger.dispose();
  b.ledger.dispose();
});

test('foreign user records append no bytes and keep no disk proofs when nothing is open', async () => {
  const folder = new MemoryStateFolder();
  const store = await AttemptStateStore.open(folder.port([AttemptsFile]), 'ferret-a');
  const r = world(store);
  for (let at = 0; at < FOREIGN; at += 1) {
    r.texts.set(`foreign-${at}`, `invented words ${at}`);
    r.proof({ key: `uuid-${at}`, recordId: `foreign-${at}`, via: 'transcript' });
  }
  await flush();
  expect(folder.raw(AttemptsFile, 'ferret-a')).toBeUndefined();
  expect((await store.snapshot()).proofs).toHaveLength(0);
  expect(r.textReads()).toBe(0);
  console.log(JSON.stringify({ foreignRecords: FOREIGN, proofBytesWritten: 0, retainedProofs: 0 }));
  r.ledger.dispose();
});

test(`${SENDS} equal sends with one missing record use proof deltas and keep the ambiguity`, async () => {
  const folder = new MemoryStateFolder();
  const store = await AttemptStateStore.open(folder.port([AttemptsFile]), 'ferret-a');
  const r = world(store);
  let worstProofMs = 0;
  for (let at = 0; at < SENDS; at += 1) {
    const sendId = `send-${at}`;
    await r.ledger.send({ sendId, text: 'continue', order: ['typed'] });
    r.settle({ sendId, n: 1, result: at === 0 ? { result: 'unknown', reason: 'answer lost' } : { result: 'acked' } });
    await flush();
    if (at === 0) continue;
    const recordId = `record-${at}`;
    r.texts.set(recordId, 'continue');
    const start = performance.now();
    r.proof({ key: `uuid-${at}`, recordId, via: 'transcript' });
    await flush();
    worstProofMs = Math.max(worstProofMs, performance.now() - start);
  }
  await r.clock.advance(60_000);
  await flush();
  const bytes = folder.raw(AttemptsFile, 'ferret-a') ?? '';
  const lines = bytes
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { addProofs?: readonly unknown[] });
  for (const line of lines) if (line.addProofs !== undefined) expect(line.addProofs).toHaveLength(1);
  expect((await store.pending()).filter(entry => entry.words !== undefined)).toHaveLength(SENDS);
  expect((await r.ledger.status(`send-${SENDS - 1}`))?.state).toBe('unconfirmed');
  expect(r.textReads()).toBe(SENDS - 1); // Each record's words were read and hashed once.
  console.log(
    JSON.stringify({
      sends: SENDS,
      missingRecords: 1,
      fileBytes: Buffer.byteLength(bytes),
      worstProofMs,
      textReads: r.textReads(),
    }),
  );
  r.ledger.dispose();
});
