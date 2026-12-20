import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { AttemptSettled, DeliverRequest, SendProof } from '../../../contract/index.ts';
import {
  ProofEventSchema,
  SEND_TEXT_MAX_BYTES,
  SendRequestSchema,
  SettledEventSchema,
  deliverOf,
  proofOf,
  settledOf,
  wireOfDeliver,
  wireOfProof,
  wireOfSettled,
} from '../../../contract/tail/send-wire.ts';

const request: DeliverRequest = {
  sendId: 's1',
  attempt: { n: 1, channel: 'mcp-channel', key: 'k', phase: 'prepared', at: instantFromEpochMs(1_000) },
  text: 'hello',
};

describe('the send wire', () => {
  test('a delivery crosses the bus and comes back the same; a body that does not fit its schema is refused', () => {
    const wire = wireOfDeliver('oak', request);
    expect(SendRequestSchema.safeParse(wire).success).toBe(true);
    expect(deliverOf(wire)).toEqual(request);
    for (const bad of [
      { ...wire, ferretId: '' },
      { ...wire, sendId: '' },
      { ...wire, attempt: { ...wire.attempt, n: 0 } },
      { ...wire, attempt: { ...wire.attempt, channel: 'carrier-pigeon' } },
      { ...wire, text: 'x'.repeat(SEND_TEXT_MAX_BYTES + 1) },
    ])
      expect(SendRequestSchema.safeParse(bad).success).toBe(false);
  });

  test('a settled attempt carries exactly one of the three results, each with what it needs', () => {
    for (const result of [
      { result: 'acked', key: 'k' },
      { result: 'acked' },
      { result: 'refused', reason: 'no pane' },
      { result: 'unknown', reason: 'timed out' },
      { result: 'unknown', reason: 'timed out', key: 'client-demo' },
    ] as const) {
      const settled: AttemptSettled = { sendId: 's1', n: 2, result };
      const wire = wireOfSettled('oak', settled);
      expect(SettledEventSchema.safeParse(wire).success).toBe(true);
      expect(settledOf(wire)).toEqual(settled);
    }
    expect(
      SettledEventSchema.safeParse({ ferretId: 'oak', sendId: 's', n: 1, result: { result: 'refused' } }).success,
    ).toBe(false);
    expect(
      SettledEventSchema.safeParse({ ferretId: 'oak', sendId: 's', n: 1, result: { result: 'sent' } }).success,
    ).toBe(false);
  });

  test('a proof keeps the key the harness carried and the way it was seen', () => {
    const proof: SendProof = { key: 'uuid-1', recordId: 'r9', via: 'transcript' };
    const wire = wireOfProof('oak', proof);
    expect(ProofEventSchema.safeParse(wire).success).toBe(true);
    expect(proofOf(wire)).toEqual(proof);
    expect(ProofEventSchema.safeParse({ ...wire, via: 'guess' }).success).toBe(false);
    expect(ProofEventSchema.safeParse({ ...wire, key: '' }).success).toBe(false);
  });
});
