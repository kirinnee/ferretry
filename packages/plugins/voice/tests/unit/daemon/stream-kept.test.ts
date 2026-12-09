import { describe, expect, test } from 'bun:test';
import { ApiError, type CallContext } from '@ferretry/kernel/contract';
import { KEPT_WORDS_MAX_BYTES, KeptAssembler } from '../../../contract/index.ts';
import { KEPT_TTL_MS, KeptOffer, KeptStore, keptRoutes, type KeptDeps } from '../../../daemon/lib/stream/kept.ts';
import { StreamRegistry } from '../../../daemon/lib/stream/registry.ts';

const kept = (turn: number, words = 'check the build') => ({ streamId: 's1', turn, words });

describe('the kept-words store: one entry per (device, ferret), ten minutes, 4 KiB of bytes', () => {
  test('a newer turn replaces the older for the same device and ferret; another ferret or device is its own entry', () => {
    const store = new KeptStore();
    expect(store.keep('d1', 'f1', kept(1), 0)).toBe(true);
    expect(store.keep('d1', 'f1', kept(2, 'newer'), 1)).toBe(true);
    expect(store.keep('d1', 'f2', kept(1), 1)).toBe(true);
    expect(store.keep('d2', 'f1', kept(1), 1)).toBe(true);
    expect(store.peek('d1', 'f1', 2)).toMatchObject({ turn: 2, words: 'newer' });
    expect(store.peek('d1', 'f2', 2)?.turn).toBe(1);
    expect(store.peek('d2', 'f1', 2)?.turn).toBe(1);
  });

  test('an entry is gone after ten minutes (and not a moment before)', () => {
    const store = new KeptStore();
    store.keep('d1', 'f1', kept(1), 1_000);
    expect(store.peek('d1', 'f1', 1_000 + KEPT_TTL_MS - 1)).toBeDefined();
    expect(store.peek('d1', 'f1', 1_000 + KEPT_TTL_MS)).toBeUndefined();
  });

  test('the cap counts UTF-8 BYTES: 4,096 ASCII letters fit, 1,366 CJK letters (4,098 bytes) do not, and nothing is kept for them', () => {
    const store = new KeptStore();
    expect(store.keep('d1', 'f1', kept(1, 'a'.repeat(KEPT_WORDS_MAX_BYTES)), 0)).toBe(true);
    expect(store.keep('d1', 'f2', kept(1, '漢'.repeat(1_366)), 0)).toBe(false);
    expect(store.peek('d1', 'f2', 0)).toBeUndefined();
    expect(store.keep('d1', 'f3', kept(1, '   '), 0)).toBe(false);
  });

  test('a too-long NEW turn does not leave the older one offered as if it were the latest', () => {
    const store = new KeptStore();
    store.keep('d1', 'f1', kept(1), 0);
    expect(store.keep('d1', 'f1', kept(2, 'a'.repeat(KEPT_WORDS_MAX_BYTES + 1)), 0)).toBe(false);
    // The older turn stays: it is still words the person said and never sent; the phone shows it as turn 1.
    expect(store.peek('d1', 'f1', 0)?.turn).toBe(1);
  });

  test('the store is bounded: the oldest entry goes first', () => {
    const store = new KeptStore();
    for (let index = 0; index < 70; index += 1) store.keep(`d${index}`, 'f', kept(1), index);
    expect(store.peek('d0', 'f', 70)).toBeUndefined();
    expect(store.peek('d69', 'f', 70)).toBeDefined();
  });
});

describe('the offer: pieces that fit, once per entry', () => {
  test('pieces reassemble to the whole, none cuts a surrogate pair, and an entry is offered once', () => {
    const store = new KeptStore();
    const words = Array.from({ length: 300 }, (_, index) => `w${index}😀`).join(' ');
    store.keep('d', 'f', kept(3, words), 0);
    const entry = store.peek('d', 'f', 0);
    const offer = new KeptOffer();
    const assembler = new KeptAssembler();
    let whole: string | undefined;
    for (;;) {
      const piece = offer.next(entry, candidate => candidate.text.length <= 200);
      if (piece === undefined) break;
      expect(piece.text.length).toBeLessThanOrEqual(200);
      expect(/[\ud800-\udbff]$/u.test(piece.text)).toBe(false);
      whole = assembler.accept(piece)?.words ?? whole;
    }
    expect(whole).toBe(words);
    expect(offer.next(entry, () => true)).toBeUndefined();
  });

  test('an entry that is mid-send or sent is not offered; a replacement entry is offered afresh', () => {
    const store = new KeptStore();
    const offer = new KeptOffer();
    store.keep('d', 'f', kept(1, 'one'), 0);
    const first = store.peek('d', 'f', 0);
    expect(offer.next(first, () => true)?.text).toBe('one');
    store.keep('d', 'f', kept(2, 'two'), 1);
    const second = store.peek('d', 'f', 1);
    if (second !== undefined) second.state = 'sending';
    expect(offer.next(second, () => true)).toBeUndefined();
    if (second !== undefined) second.state = 'kept';
    expect(offer.next(second, () => true)).toMatchObject({ turn: 2, offset: 0, text: 'two' });
  });
});

function rig(overrides: Partial<KeptDeps> & { refuse?: boolean; granted?: boolean } = {}) {
  const sent: { ferretId: string; message: string; sendId: string }[] = [];
  const audited: string[] = [];
  const registry = new StreamRegistry();
  let now = 1_000_000;
  let gate = overrides.granted ?? true;
  const deps: KeptDeps = {
    registry,
    clock: { nowMs: () => now },
    send: () => async (ferretId, message, sendId) => {
      sent.push({ ferretId, message, sendId });
      return overrides.refuse === true ? { ok: false, code: 'send_refused' } : { ok: true };
    },
    resolveFerret: async reference => (reference === 'nobody' ? undefined : `id-of-${reference}`),
    mayChat: () => gate,
    deviceOf: call => (call as unknown as { device: string }).device,
    recordSent: (_call, ferretId) => void audited.push(ferretId),
    log: { info: () => undefined },
    ...overrides,
  };
  const routes = keptRoutes(deps);
  const call = (turn: string, body: unknown, device = 'd1'): CallContext =>
    ({
      device,
      params: new Map([['turn', turn]]),
      request: { text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) },
    }) as unknown as CallContext;
  const post = async (
    verb: 'send' | 'drop',
    turn: string,
    body: unknown = { ferretId: 'desk', streamId: 'abc123' },
    device = 'd1',
  ) => await routes[`POST /v1/voice/kept/:turn/${verb}`](call(turn, body, device));
  return {
    registry,
    sent,
    audited,
    post,
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
    revoke: () => {
      gate = false;
    },
    keepFor: (device = 'd1', turn = 1, words = 'check the build') =>
      registry.kept.keep(device, 'id-of-desk', { streamId: 'abc123', turn, words }, now),
  };
}

const bodyOf = (response: unknown): unknown => JSON.parse((response as { body: string }).body);

describe('POST /v1/voice/kept/:turn/send and /drop', () => {
  test('Send delivers the words under the turn’s ORIGINAL id as "(voice) …", audits the ferret, and answers sent', async () => {
    const r = rig();
    r.keepFor();
    expect(bodyOf(await r.post('send', '1'))).toEqual({ state: 'sent' });
    expect(r.sent).toEqual([{ ferretId: 'id-of-desk', message: '(voice) check the build', sendId: 'abc123:1' }]);
    expect(r.audited).toEqual(['id-of-desk']);
  });

  test('Send twice is ONE message: a double tap, and a tap after the first answer both say sent and send nothing more', async () => {
    const r = rig();
    r.keepFor();
    const [one, two] = await Promise.allSettled([r.post('send', '1'), r.post('send', '1')]);
    // The second tap while the first is in flight is refused as "being sent"; either way one send.
    expect([one?.status, two?.status].includes('fulfilled')).toBe(true);
    expect(bodyOf(await r.post('send', '1'))).toEqual({ state: 'sent' });
    expect(r.sent).toHaveLength(1);
    expect(r.audited).toHaveLength(1);
  });

  test('a send the ferret refused keeps the words, says so, and a retry reuses the same id', async () => {
    const r = rig({ refuse: true });
    r.keepFor();
    await expect(r.post('send', '1')).rejects.toMatchObject({ status: 502, code: 'send_refused' });
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())?.state).toBe('kept');
    await expect(r.post('send', '1')).rejects.toBeInstanceOf(ApiError);
    expect(r.sent.map(item => item.sendId)).toEqual(['abc123:1', 'abc123:1']);
    expect(r.audited).toEqual([]);
  });

  test('fleet.use is asked again at Send: a grant narrowed since the turn was kept refuses it, and nothing is sent', async () => {
    const r = rig();
    r.keepFor();
    r.revoke();
    await expect(r.post('send', '1')).rejects.toMatchObject({ status: 403, code: 'fleet_not_granted' });
    expect(r.sent).toEqual([]);
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())?.state).toBe('kept');
  });

  test('it is this device’s words only: another device, an expired entry and a stranger ferret find nothing', async () => {
    const r = rig();
    r.keepFor();
    await expect(r.post('send', '1', { ferretId: 'desk', streamId: 'abc123' }, 'd2')).rejects.toMatchObject({
      status: 404,
      code: 'nothing_kept',
    });
    await expect(r.post('send', '1', { ferretId: 'nobody', streamId: 'abc123' })).rejects.toMatchObject({
      status: 404,
      code: 'ferret_unknown',
    });
    r.advance(KEPT_TTL_MS + 1);
    await expect(r.post('send', '1')).rejects.toMatchObject({ status: 404, code: 'nothing_kept' });
    expect(r.sent).toEqual([]);
  });

  test('a bad turn or body is a 400, never a send', async () => {
    const r = rig();
    r.keepFor();
    await expect(r.post('send', 'x')).rejects.toMatchObject({ status: 400 });
    await expect(r.post('send', '-1')).rejects.toMatchObject({ status: 400 });
    await expect(r.post('send', '1', 'not json')).rejects.toMatchObject({ status: 400 });
    await expect(r.post('send', '1', {})).rejects.toMatchObject({ status: 400 });
    await expect(r.post('send', '1', { ferretId: 'desk' })).rejects.toMatchObject({ status: 400 }); // no stream named
    expect(r.sent).toEqual([]);
  });

  test('M1: Send and Drop name (stream, turn): words of ANOTHER stream with the same turn number are never sent or dropped', async () => {
    const r = rig();
    // Stream X kept turn 1 ("A") and the phone shows it; stream Y then kept ITS turn 1 ("B"), replacing A.
    r.registry.kept.keep('d1', 'id-of-desk', { streamId: 'streamY', turn: 1, words: 'B' }, r.now());
    const heldA = { ferretId: 'desk', streamId: 'streamX' };
    await expect(r.post('send', '1', heldA)).rejects.toMatchObject({ status: 409, code: 'kept_changed' });
    expect(r.sent).toEqual([]);
    expect(r.audited).toEqual([]);
    expect(bodyOf(await r.post('drop', '1', heldA))).toEqual({ state: 'dropped' });
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())?.words).toBe('B'); // Y's words survive X's Drop
    // A different TURN of the same stream is no match either.
    await expect(r.post('send', '2', { ferretId: 'desk', streamId: 'streamY' })).rejects.toMatchObject({ status: 409 });
    expect(r.sent).toEqual([]);
    // The matching pair sends, under Y's own id.
    expect(bodyOf(await r.post('send', '1', { ferretId: 'desk', streamId: 'streamY' }))).toEqual({ state: 'sent' });
    expect(r.sent).toEqual([{ ferretId: 'id-of-desk', message: '(voice) B', sendId: 'streamY:1' }]);
  });

  test('Drop deletes the words, is idempotent, and only the named turn', async () => {
    const r = rig();
    r.keepFor('d1', 5);
    expect(bodyOf(await r.post('drop', '4'))).toEqual({ state: 'dropped' });
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())).toBeDefined();
    expect(bodyOf(await r.post('drop', '5'))).toEqual({ state: 'dropped' });
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())).toBeUndefined();
    expect(bodyOf(await r.post('drop', '5'))).toEqual({ state: 'dropped' });
    expect(r.sent).toEqual([]);
  });

  test('Conversation off: a 409, the words stay kept', async () => {
    const r = rig({ send: () => undefined });
    r.keepFor();
    await expect(r.post('send', '1')).rejects.toMatchObject({ status: 409, code: 'voice_unavailable' });
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())?.state).toBe('kept');
  });
});

describe('the machine failing under a kept-words ask', () => {
  test('a name lookup that throws is "no ferret answers to that name", never a 500', async () => {
    const r = rig({
      resolveFerret: async () => {
        throw new Error('fleet unavailable');
      },
    });
    r.keepFor();
    await expect(r.post('send', '1')).rejects.toMatchObject({ status: 404, code: 'ferret_unknown' });
    await expect(r.post('drop', '1')).rejects.toMatchObject({ status: 404, code: 'ferret_unknown' });
    expect(r.sent).toEqual([]);
  });

  test('a send that THROWS (not just refuses) keeps the words, audits nothing, and says the machine could not hand it over', async () => {
    const r = rig({
      send: () => async () => {
        throw new Error('mailbox down');
      },
    });
    r.keepFor();
    await expect(r.post('send', '1')).rejects.toMatchObject({ status: 502, code: 'send_refused' });
    expect(r.registry.kept.peek('d1', 'id-of-desk', r.now())?.state).toBe('kept');
    expect(r.audited).toEqual([]);
  });
});
