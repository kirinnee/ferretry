import { describe, expect, it } from 'bun:test';
import {
  buildStartBody,
  canStartFerret,
  emptyNewFerretDraft,
  type NewFerretDraft,
  adoptHeld,
  isRestoredWithFiles,
  keepableAttempt,
  knownByAttempt,
  restoredAttempt,
  sealedAttempt,
  startAttemptFor,
  startedByAttempt,
  startFerret,
} from '../../../../app/features/new-ferret/new-ferret-draft.ts';
import { type Call, scripted } from '../support/client.ts';

const draft = (overrides: Partial<NewFerretDraft> = {}): NewFerretDraft => ({
  ...emptyNewFerretDraft,
  runtime: 'claude-a',
  folder: '/work/a',
  prompt: 'Go',
  ...overrides,
});

/**
 * Runs `body` in a browser with no WebCrypto, then puts back the exact `crypto` the host had. The whole
 * `crypto` global is swapped, never its `subtle`: depending on the runtime `subtle` is a locked own
 * property (stubbing it throws) or inherited from the prototype (Bun 1.4.4 — an own stub shadows it,
 * there is no own descriptor to restore, and every later file in the one-process unit tier loses it).
 */
const withoutWebCrypto = async (body: () => Promise<void>): Promise<void> => {
  const host = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const real = globalThis.crypto;
  // Ids still mint (`randomUUID` predates `subtle` in every browser); only the digest is missing.
  const noSubtle = { randomUUID: () => real.randomUUID(), getRandomValues: real.getRandomValues.bind(real) };
  Object.defineProperty(globalThis, 'crypto', { value: noSubtle, configurable: true, writable: true });
  try {
    await body();
  } finally {
    if (host === undefined) Reflect.deleteProperty(globalThis, 'crypto');
    else Object.defineProperty(globalThis, 'crypto', host);
  }
};

describe('canStartFerret', () => {
  it('needs a runtime, a folder and — in auto mode — a prompt', () => {
    expect(canStartFerret(emptyNewFerretDraft, false)).toBeFalse();
    expect(canStartFerret(draft(), false)).toBeTrue();
    expect(canStartFerret(draft({ runtime: '  ' }), false)).toBeFalse();
    expect(canStartFerret(draft({ folder: ' ' }), false)).toBeFalse();
    expect(canStartFerret(draft({ prompt: ' ' }), false)).toBeFalse();
  });

  it('lets an interactive ferret start bare, and nothing start twice', () => {
    expect(canStartFerret(draft({ mode: 'interactive', prompt: '' }), false)).toBeTrue();
    expect(canStartFerret(draft(), true)).toBeFalse();
  });
});

describe('buildStartBody', () => {
  it('trims text, drops blanks and sends the options flat as the daemon parses them', () => {
    expect(
      buildStartBody(
        draft({
          runtime: ' claude-a ',
          folder: ' /work/a ',
          model: ' opus ',
          title: ' Site redesign ',
          prompt: ' Go ',
          fast: true,
          remoteControl: true,
        }),
      ),
    ).toEqual({
      runtime: 'claude-a',
      folder: '/work/a',
      model: 'opus',
      mode: 'auto',
      fast: true,
      remoteControl: true,
      title: 'Site redesign',
      prompt: 'Go',
    });
  });

  it('sends fast and Remote Control only when they were asked for', () => {
    const body = buildStartBody(draft({ model: '', title: '  ' }));
    expect(body).toEqual({ runtime: 'claude-a', folder: '/work/a', mode: 'auto', prompt: 'Go' });
    // An empty task name is sent as none, so the conversation names the ferret from its first message.
    expect(body).not.toHaveProperty('title');
    expect(body).not.toHaveProperty('label');
    expect(body).not.toHaveProperty('fast');
    expect(body).not.toHaveProperty('remoteControl');
  });

  it('refuses a body the daemon would refuse: a runtime that is not a name, or no folder', () => {
    expect(() => buildStartBody(draft({ runtime: 'Not A Runtime!' }))).toThrow();
    expect(() => buildStartBody(draft({ folder: '' }))).toThrow();
  });
});

describe('startFerret', () => {
  it('posts the body through the route key and answers the new ferret’s id', async () => {
    const calls: Call[] = [];
    const started = await startFerret(scripted({ 'POST /v1/ferrets': { id: 'f9' } }, calls), draft());
    expect(started).toEqual({ id: 'f9' });
    expect(calls).toEqual([
      {
        route: 'POST /v1/ferrets',
        params: undefined,
        query: undefined,
        body: { runtime: 'claude-a', folder: '/work/a', mode: 'auto', prompt: 'Go' },
        headers: { 'x-fy-request-id': expect.any(String) },
      },
    ]);
  });

  it('E-266 hands back the daemon’s “Started without Fast” sentence with the id, and nothing when there is none', async () => {
    const notice = 'Started without Fast: Codex’s model list is still loading; try again in a few seconds';
    const noted = await startFerret(scripted({ 'POST /v1/ferrets': { id: 'f9', notice } }), draft());
    expect(noted).toEqual({ id: 'f9', notice });
    expect(await startFerret(scripted({ 'POST /v1/ferrets': { id: 'f9' } }), draft())).toEqual({ id: 'f9' });
  });

  it('carries a request id the daemon requires (a start with none is refused), the caller’s own when given', async () => {
    const calls: Call[] = [];
    const client = scripted({ 'POST /v1/ferrets': { id: 'f9' } }, calls);
    await startFerret(client, draft());
    await startFerret(client, draft(), 'req-1');
    expect(calls[0]?.headers?.['x-fy-request-id']).toMatch(/\S+/u);
    expect(calls[1]?.headers).toEqual({ 'x-fy-request-id': 'req-1' });
  });

  it('lets a daemon refusal through with its own sentence, and refuses an answer with no id', async () => {
    await expect(startFerret(scripted({ 'POST /v1/ferrets': new Error('no such runtime') }), draft())).rejects.toThrow(
      'no such runtime',
    );
    await expect(startFerret(scripted({ 'POST /v1/ferrets': {} }), draft())).rejects.toThrow();
  });
});

/** A daemon that commits starts by (request id, body) like the real one, and a transport that can lose a successful answer. */
function daemonThatLosesAnswers(loseFirst: number) {
  const started = new Map<string, { payload: string; id: string }>();
  const posts: string[] = [];
  let lost = 0;
  const client = scripted({
    'POST /v1/ferrets': (call: Call) => {
      const requestId = call.headers?.['x-fy-request-id'] ?? '';
      posts.push(requestId);
      const payload = JSON.stringify(call.body);
      const held = started.get(requestId);
      const id = held?.payload === payload ? held.id : `f${String(started.size + 1)}`;
      if (held === undefined) started.set(requestId, { payload, id });
      // The start is COMMITTED; only the answer is lost.
      if (lost < loseFirst) {
        lost += 1;
        throw new TypeError('fetch failed');
      }
      return { id };
    },
    'GET /v1/ferrets/by-request/:requestId': () => {
      throw new Error('recovery unavailable');
    },
  });
  return { client, started, posts };
}

describe('a start whose answer was lost', () => {
  it('keeps one attempt for the same draft, so a resubmit after a lost answer starts ONE ferret', async () => {
    const world = daemonThatLosesAnswers(3);
    const first = startAttemptFor(draft());
    await expect(startFerret(world.client, draft(), first)).rejects.toThrow('fetch failed');

    // The page keeps the attempt and the person presses Submit again with the draft unchanged.
    const again = startAttemptFor(draft(), first);
    expect(again).toBe(first);
    const started = await startFerret(world.client, draft(), again);

    expect(started).toEqual({ id: 'f1' });
    expect(world.started.size).toBe(1);
    expect(new Set(world.posts).size).toBe(1);
  });

  it('mints a fresh id only for a draft that changed: a genuinely new start', () => {
    const first = startAttemptFor(draft());
    expect(startAttemptFor(draft(), first)).toBe(first);
    const changed = startAttemptFor(draft({ prompt: 'Go elsewhere' }), first);
    expect(changed.requestId).not.toBe(first.requestId);
    expect(changed.payload).not.toBe(first.payload);
  });

  it('retries the same POST once and then asks the daemon which ferret that request id started', async () => {
    const calls: Call[] = [];
    let posts = 0;
    const client = scripted(
      {
        'POST /v1/ferrets': () => {
          posts += 1;
          throw new TypeError('fetch failed');
        },
        'GET /v1/ferrets/by-request/:requestId': { id: 'f7' },
      },
      calls,
    );
    const attempt = startAttemptFor(draft());

    expect(await startFerret(client, draft(), attempt)).toEqual({ id: 'f7' });

    expect(posts).toBe(2);
    const recovery = calls.at(-1);
    expect(recovery?.params).toEqual({ requestId: attempt.requestId });
    // The digest is the sha-256 of the exact body text the attempt holds.
    const expected = new Bun.CryptoHasher('sha256').update(attempt.payload).digest('hex');
    expect(recovery?.query).toEqual({ payload: expected });
  });

  it('throws the original failure when this browser cannot digest the body, so recovery cannot be asked', async () => {
    await withoutWebCrypto(async () => {
      const calls: Call[] = [];
      const client = scripted({ 'POST /v1/ferrets': new TypeError('fetch failed') }, calls);

      await expect(startFerret(client, draft(), startAttemptFor(draft()))).rejects.toThrow('fetch failed');
      expect(calls.map(call => call.route)).toEqual(['POST /v1/ferrets', 'POST /v1/ferrets']);
    });
  });

  it('hands WebCrypto back exactly as it found it, even where `subtle` is inherited (a DOM preload’s crypto)', async () => {
    // The whole unit tier runs in ONE process: a crypto left without `subtle` breaks every later file that mints a key.
    const real = globalThis.crypto;
    const inherited = Object.create({
      subtle: real.subtle,
      randomUUID: () => real.randomUUID(),
      getRandomValues: real.getRandomValues.bind(real),
    }) as Crypto;
    const host = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: inherited, configurable: true, writable: true });
    try {
      await withoutWebCrypto(async () => {
        expect(globalThis.crypto?.subtle).toBeUndefined();
      });
      expect(globalThis.crypto).toBe(inherited);
      expect(typeof globalThis.crypto.subtle.digest).toBe('function');
    } finally {
      if (host !== undefined) Object.defineProperty(globalThis, 'crypto', host);
    }
    expect(typeof globalThis.crypto.subtle.generateKey).toBe('function');
  });

  it('throws a daemon refusal at once: an answered start did not happen, and nothing is retried', async () => {
    const calls: Call[] = [];
    const refusal = Object.assign(new Error('no such runtime'), { status: 404 });
    const client = scripted({ 'POST /v1/ferrets': refusal }, calls);

    await expect(startFerret(client, draft(), startAttemptFor(draft()))).rejects.toThrow('no such runtime');
    expect(calls).toHaveLength(1);
  });

  it('throws the original failure when the recovery finds nothing, and the attempt can be sent again', async () => {
    const world = daemonThatLosesAnswers(2);
    const attempt = startAttemptFor(draft());

    await expect(startFerret(world.client, draft(), attempt)).rejects.toThrow('fetch failed');
    expect(await startFerret(world.client, draft(), attempt)).toEqual({ id: 'f1' });
  });
});

describe('a start that carries files', () => {
  const FILE = { filename: 'plan.txt', mime: 'text/plain', base64: 'aGVsbG8=' };

  it('puts the files in the body as initialAttachments, and nothing when there are none', () => {
    expect(buildStartBody(draft()).initialAttachments).toBeUndefined();
    expect(buildStartBody(draft(), []).initialAttachments).toBeUndefined();
    expect(buildStartBody(draft(), [FILE]).initialAttachments).toEqual([FILE]);
  });

  it('keeps the attempt for the same words and files, and makes a new one when a file was added or taken off', () => {
    const first = startAttemptFor(draft(), undefined, [FILE]);
    expect(startAttemptFor(draft(), first, [FILE])).toBe(first);
    expect(startAttemptFor(draft(), first, [])).not.toBe(first);
    expect(startAttemptFor(draft(), first, [FILE, { ...FILE, filename: 'b.txt' }]).requestId).not.toBe(first.requestId);
  });

  it('keeps a start with files as its id and digest only, never as the body, and reads an old record as before', async () => {
    const withFiles = await sealedAttempt(startAttemptFor(draft(), undefined, [FILE]));
    expect(withFiles.digest).toMatch(/^[0-9a-f]{64}$/u);
    const kept = keepableAttempt(withFiles);
    expect(kept).toEqual({ requestId: withFiles.requestId, digest: withFiles.digest });
    expect(JSON.stringify(kept)).not.toContain(FILE.base64);
    const plain = startAttemptFor(draft());
    expect(keepableAttempt(plain)).toEqual({ requestId: plain.requestId, payload: plain.payload });
    // Read back: the old form (a body) as it was, the new one (a digest) as a start that carried files.
    expect(restoredAttempt({ requestId: 'r', payload: '{"a":1}' })).toEqual({ requestId: 'r', payload: '{"a":1}' });
    expect(restoredAttempt({ requestId: 'r', digest: 'd'.repeat(64) })).toEqual({
      requestId: 'r',
      payload: '',
      digest: 'd'.repeat(64),
      withFiles: true,
    });
    // A start with files and no digest (no WebCrypto) is not kept at all: its files are never put in the store.
    expect(keepableAttempt(startAttemptFor(draft(), undefined, [FILE]))).toBeUndefined();
  });

  it('the SAME files again take the HELD request id; other files, or no files, keep their own', async () => {
    const held = restoredAttempt({
      requestId: 'held-id',
      digest: (await sealedAttempt(startAttemptFor(draft(), undefined, [FILE]))).digest,
    });
    expect(isRestoredWithFiles(held)).toBe(true);
    const same = await sealedAttempt(startAttemptFor(draft(), held, [FILE]));
    expect(adoptHeld(same, held).requestId).toBe('held-id');
    const other = await sealedAttempt(startAttemptFor(draft(), held, [{ ...FILE, base64: 'ZGU=' }]));
    expect(adoptHeld(other, held).requestId).not.toBe('held-id');
    expect(adoptHeld(startAttemptFor(draft(), held), held).requestId).not.toBe('held-id');
    expect(adoptHeld(same, undefined)).toBe(same);
  });

  it('knows a start by its digest in ANY state (also one still starting), and says nothing for an unknown one', async () => {
    const calls: Call[] = [];
    const starting = scripted({ 'GET /v1/ferrets/by-request/:requestId': { id: 'F3', state: 'starting' } }, calls);
    const restored = restoredAttempt({ requestId: 'req-3', digest: 'b'.repeat(64) });
    expect(await knownByAttempt(starting, restored)).toBe('F3');
    expect(await knownByAttempt(scripted({}, []), restored)).toBeUndefined();
  });

  it('asks the daemon about a restored start by its digest, and a reload without the files is a new start', async () => {
    const calls: Call[] = [];
    const client = scripted({ 'GET /v1/ferrets/by-request/:requestId': { id: 'F2', state: 'running' } }, calls);
    const restored = restoredAttempt({ requestId: 'req-9', digest: 'a'.repeat(64) });
    expect(await startedByAttempt(client, restored)).toBe('F2');
    expect(calls[0]?.query).toEqual({ payload: 'a'.repeat(64) });
    // The files are gone after a reload: the same words with no files are another body, so another request.
    expect(startAttemptFor(draft(), restored).requestId).not.toBe('req-9');
  });

  it('sends them with the start call', async () => {
    const calls: Call[] = [];
    const client = scripted({ 'POST /v1/ferrets': { id: 'F1' } }, calls);
    await startFerret(client, draft(), 'req-1', [FILE]);
    const body = calls[0]?.body as { initialAttachments?: unknown } | undefined;
    expect(body?.initialAttachments).toEqual([FILE]);
  });
});
