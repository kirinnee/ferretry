import { expect, test } from 'bun:test';
import type { BusPeer, BusRequestId, BusResult } from '@ferretry/kernel/contract/bus';
import { instantFromEpochMs } from '@ferretry/std';
import { SEND_TEXT_MAX_BYTES, type DeliverRequest, type TailsSendApi } from '../../../../contract/index.ts';
import { createTailSendBridge } from '../../../../daemon/lib/tail-send-bridge.ts';

const at = instantFromEpochMs(1_800_000_000_000);
const request: DeliverRequest = {
  sendId: 'invented-send',
  text: 'Invented outbound words.',
  attempt: { n: 1, channel: 'mcp-channel', phase: 'handed', at },
};
const settled = (ferretId = 'oak') => ({
  ferretId,
  sendId: request.sendId,
  n: 1,
  result: { result: 'acked', key: 'invented-key' },
});
const proof = (ferretId = 'oak') => ({ ferretId, key: 'invented-key', recordId: 'invented-record', via: 'transcript' });

function link() {
  const listeners = new Map<string, Set<(body: unknown) => void>>();
  const calls: { id: string; method: string; body: unknown }[] = [];
  let answer: BusResult<null> = { ok: true, value: null };
  const peer = {
    onEvent: (topic: string, listener: (body: unknown) => void) => {
      const set = listeners.get(topic) ?? new Set();
      set.add(listener);
      listeners.set(topic, set);
      return () => {
        set.delete(listener);
      };
    },
    call: async (id: string, method: string, body: unknown) => {
      calls.push({ id, method, body });
      return answer;
    },
  } as unknown as BusPeer<TailsSendApi & { readonly streams: Record<never, never> }>;
  return {
    peer,
    calls,
    listeners,
    fail: () => {
      answer = { ok: false, error: { code: 'failed', sentence: 'Invented lost answer.' } };
    },
    unattached: () => {
      answer = { ok: false, error: { code: 'refused', reason: 'no-tail', sentence: 'Not attached.' } };
    },
    emit: (topic: string, body: unknown) => {
      for (const listener of listeners.get(topic) ?? []) listener(body);
    },
  };
}
function world() {
  let ids = 0;
  let stopped = false;
  const bridge = createTailSendBridge({ newId: () => `invented-${++ids}` as BusRequestId, stopped: () => stopped });
  return {
    bridge,
    stopFerret: () => {
      stopped = true;
    },
  };
}

test('handover keeps outbound words, strips private attempt metadata, and scopes ids and answers to the ferret', async () => {
  const { bridge } = world();
  const host = link();
  bridge.onState('up', () => host.peer);
  const a = bridge.port('oak');
  const b = bridge.port('elm');
  const heard: string[] = [];
  a.onSettled(() => {
    heard.push('oak answer');
  });
  a.onProof(() => {
    heard.push('oak proof');
  });
  b.onSettled(() => {
    heard.push('elm answer');
  });
  const privateRequest = { ...request, attempt: { ...request.attempt, processIdentity: 'invented-private-identity' } };
  await a.deliver(privateRequest);
  await b.deliver(privateRequest);
  expect(host.calls[0]?.body).toEqual({ ferretId: 'oak', ...request });
  expect(host.calls[0]?.id).toContain('oak');
  expect(host.calls[1]?.id).toContain('elm');
  expect(host.calls[0]?.id).not.toBe(host.calls[1]?.id);
  host.emit('tails.settled', settled());
  host.emit('tails.proof', proof());
  host.emit('tails.settled', settled('elm'));
  host.emit('tails.settled', settled('nobody'));
  host.emit('tails.proof', { ...proof(), via: 'invented-untrusted-value' });
  host.emit('tails.settled', { ...settled(), n: 0 });
  expect(heard).toEqual(['oak answer', 'oak proof', 'elm answer']);
  bridge.stop();
});

test('a down host provides no execution permission and a failed bus answer is uncertainty, never an automatic resend', async () => {
  const { bridge } = world();
  const host = link();
  const port = bridge.port('oak');
  expect(port.up()).toBe(false);
  await expect(port.deliver(request)).rejects.toThrow();
  bridge.onState('stopped', () => {
    throw new Error('must not ask for a down peer');
  });
  bridge.onState('up', () => host.peer);
  expect(port.up()).toBe(true);
  host.fail();
  await expect(port.deliver(request)).rejects.toThrow();
  expect(host.calls).toHaveLength(1);
  bridge.stop();
  expect(port.up()).toBe(false);
});

test('replacing a link ignores an event already queued by the old host, while listeners survive the return', () => {
  const { bridge } = world();
  const old = link();
  const current = link();
  let heard = 0;
  bridge.port('oak').onProof(() => {
    heard += 1;
  });
  bridge.onState('up', () => old.peer);
  const queued = [...old.listeners.get('tails.proof')!][0]!;
  bridge.onState('up', () => current.peer);
  queued(proof());
  current.emit('tails.proof', proof());
  expect(heard).toBe(1);
  expect(old.listeners.get('tails.proof')?.size).toBe(0);
  bridge.onState('stopped', () => current.peer);
  current.emit('tails.proof', proof());
  expect(heard).toBe(1);
  bridge.stop();
});

test('a final-read notice is scoped, requires a named file and stopped process, and can be cancelled', () => {
  const w = world();
  const files: string[] = [];
  const cancel = w.bridge.port('oak').onDrained(file => {
    files.push(file!);
  });
  w.bridge.drained('oak', '/invented/one');
  expect(files).toEqual([]);
  w.stopFerret();
  w.bridge.drained('oak', undefined);
  w.bridge.drained('elm', '/invented/other');
  w.bridge.drained('oak', '/invented/one');
  expect(files).toEqual(['/invented/one']);
  cancel();
  w.bridge.drained('oak', '/invented/two');
  expect(files).toEqual(['/invented/one']);
  w.bridge.stop();
});

test('one broken subscriber never takes a committed answer or proof away from another subscriber', () => {
  const { bridge } = world();
  const host = link();
  const port = bridge.port('oak');
  bridge.onState('up', () => host.peer);
  port.onSettled(() => {
    throw new Error('invented failed subscriber');
  });
  port.onProof(() => {
    throw new Error('invented failed subscriber');
  });
  port.onDrained(() => {
    throw new Error('invented failed subscriber');
  });
  let answers = 0;
  let proofs = 0;
  const cancelAnswer = port.onSettled(() => {
    answers += 1;
  });
  const cancelProof = port.onProof(() => {
    proofs += 1;
  });
  host.emit('tails.settled', settled());
  host.emit('tails.proof', proof());
  expect([answers, proofs]).toEqual([1, 1]);
  cancelAnswer();
  cancelProof();
  host.emit('tails.settled', settled());
  host.emit('tails.proof', proof());
  expect([answers, proofs]).toEqual([1, 1]);
  bridge.stop();
});

test('an oversized request is refused before any bus call so it can return to Mailbox, never silently withheld', async () => {
  const { bridge } = world();
  const host = link();
  const port = bridge.port('oak');
  bridge.onState('up', () => host.peer);
  const results: string[] = [];
  port.onSettled(answer => {
    results.push(answer.result.result);
  });
  await port.deliver({ ...request, text: 'x'.repeat(SEND_TEXT_MAX_BYTES + 1) });
  expect(host.calls).toEqual([]);
  expect(results).toEqual(['refused']);
  bridge.stop();
});

test('a window awaiting attach returns the explicit no-tail refusal to Mailbox instead of losing the send as uncertainty', async () => {
  const { bridge } = world();
  const host = link();
  const port = bridge.port('oak');
  bridge.onState('up', () => host.peer);
  host.unattached();
  const results: string[] = [];
  port.onSettled(answer => {
    results.push(answer.result.result);
  });
  await port.deliver(request);
  expect(host.calls).toHaveLength(1);
  expect(results).toEqual(['refused']);
  bridge.stop();
});
