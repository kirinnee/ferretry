/**
 * Proves what a person's one-file speech model install does when the network, the disk or the bytes
 * misbehave: a missing Cache Storage is said so, an install that will not fit is refused before a byte moves, a
 * dropped connection keeps what it finished and resumes with a Range request (restarting the file when the
 * server ignores the range), a file that is too long, too short or the wrong bytes is deleted, and what is read
 * back is hashed again so a bundle that changed on disk is refused.
 *
 * Cache Storage is a `Map` and the network a function, so nothing here touches a browser or the internet.
 */

import { describe, it } from 'bun:test';
import { createHash } from 'node:crypto';
import should from 'should';
import {
  type ModelCacheLike,
  type ModelCacheStorage,
  type ModelInstallError,
  type PinnedBundle,
  PinnedModelStore,
  type PinnedModelStoreOptions,
} from '../../../../app/lib/stt/model-store.ts';

const PART = 16;
const BODY = Uint8Array.from({ length: 40 }, (_, index) => (index * 29 + 5) % 251);
const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const URL_OF = 'https://models.test/model.bin';

const BUNDLE: PinnedBundle = {
  name: 'Test model',
  cache: 'fy:voice:model-store-test',
  keyRoot: '/fy-stt/model-store-test',
  versionLabel: 'test · 1',
  files: [{ role: 'model', label: 'Model file', url: URL_OF, bytes: BODY.length, sha256: sha256Of(BODY) }],
};

class MemoryCache implements ModelCacheLike {
  readonly entries = new Map<string, Uint8Array>();
  failPut: ((key: string) => Error | null) | null = null;
  async put(key: string, response: Response): Promise<void> {
    const failure = this.failPut?.(key) ?? null;
    if (failure !== null) throw failure;
    this.entries.set(key, new Uint8Array(await response.arrayBuffer()));
  }
  async match(key: string): Promise<Response | undefined> {
    const hit = this.entries.get(key);
    return hit === undefined ? undefined : new Response(hit.slice());
  }
  async delete(key: string): Promise<boolean> {
    return this.entries.delete(key);
  }
  json(key: string): Record<string, unknown> {
    return JSON.parse(new TextDecoder().decode(this.entries.get(key))) as Record<string, unknown>;
  }
  setJson(key: string, value: unknown): void {
    this.entries.set(key, new TextEncoder().encode(JSON.stringify(value)));
  }
  keys(): string[] {
    return [...this.entries.keys()].sort();
  }
}

class MemoryCaches implements ModelCacheStorage {
  readonly cache = new MemoryCache();
  deleted: string[] = [];
  async open(): Promise<ModelCacheLike> {
    return this.cache;
  }
  async delete(name: string): Promise<boolean> {
    this.deleted.push(name);
    return true;
  }
}

const NOW = () => new Date('2026-12-09T00:00:00Z');
const PROGRESS = `${BUNDLE.keyRoot}/model/progress`;
const COMPLETE = `${BUNDLE.keyRoot}/model/complete`;

const storeOf = (
  caches: ModelCacheStorage | null,
  fetch: PinnedModelStoreOptions['fetch'],
  extra: Partial<PinnedModelStoreOptions> = {},
) => new PinnedModelStore({ bundle: BUNDLE, caches, fetch, partBytes: PART, now: NOW, ...extra });

const answer =
  (bytes: Uint8Array, status = 200) =>
  async () =>
    new Response(bytes.slice(), { status });

/** A body that delivers `bytes` and then fails the way a dropped connection does. */
const droppedAfter = (bytes: Uint8Array, error: Error): Response => {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) controller.error(error);
        else {
          sent = true;
          controller.enqueue(bytes);
        }
      },
    }),
  );
};

const failureOf = async (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => null,
    (error: unknown) => error,
  );
const codeOf = (error: unknown): string | undefined => (error as ModelInstallError | null)?.code;

describe('PinnedModelStore without Cache Storage', () => {
  it('says the browser cannot keep the model, and reports it absent', async () => {
    const store = storeOf(null, answer(BODY));
    should(codeOf(await failureOf(store.install()))).equal('no-storage');
    should(codeOf(await failureOf(store.read()))).equal('no-storage');
    should(await store.status()).eql({ state: 'absent' });
    await store.remove();
  });
});

describe('PinnedModelStore checks the room before it downloads', () => {
  it('refuses an install that does not fit, naming both sizes, before any request', async () => {
    let requests = 0;
    const store = storeOf(
      new MemoryCaches(),
      async () => {
        requests += 1;
        return new Response(BODY.slice());
      },
      { storage: { estimate: async () => ({ quota: 5_000_000, usage: 4_999_990 }) } },
    );
    const failure = await failureOf(store.install());
    should(codeOf(failure)).equal('quota');
    should((failure as Error).message).containEql('needs 0 MB');
    should(requests).equal(0);
  });

  it('goes ahead when the browser cannot say how much room is left', async () => {
    for (const storage of [
      { estimate: async () => ({}) },
      { estimate: () => Promise.reject(new Error('no estimate')) },
      { estimate: async () => ({ quota: 1_000_000, usage: 0 }) },
    ]) {
      const store = storeOf(new MemoryCaches(), answer(BODY), { storage });
      await store.install();
      should((await store.status()).state).equal('installed');
    }
  });

  it('turns a full disk during a write into a quota error, and any other write failure into a network one that keeps its cause', async () => {
    const full = new MemoryCaches();
    full.cache.failPut = () => Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    should(codeOf(await failureOf(storeOf(full, answer(BODY)).install()))).equal('quota');

    const broken = new MemoryCaches();
    broken.cache.failPut = () => new Error('disk exploded');
    const failure = await failureOf(storeOf(broken, answer(BODY)).install());
    should(codeOf(failure)).equal('network');
    should(((failure as ModelInstallError).cause as Error).message).equal('disk exploded');
  });
});

describe('PinnedModelStore resumes an interrupted download', () => {
  const interrupted = async (): Promise<MemoryCaches> => {
    const caches = new MemoryCaches();
    const store = storeOf(caches, async () => droppedAfter(BODY.slice(0, 20), new Error('reset')));
    const failure = await failureOf(store.install());
    should(codeOf(failure)).equal('network');
    should((failure as Error).message).containEql('stopped downloading');
    return caches;
  };

  it('keeps the finished part, then asks only for the rest with a Range request', async () => {
    const caches = await interrupted();
    const status = await storeOf(caches, answer(BODY)).status();
    should(status).eql({ state: 'partial', downloadedBytes: PART });

    const asked: (HeadersInit | undefined)[] = [];
    const store = storeOf(caches, async (_url, init) => {
      asked.push(init?.headers);
      return new Response(BODY.slice(PART), { status: 206 });
    });
    await store.install();
    should(asked).eql([{ range: `bytes=${PART}-` }]);
    should((await store.status()).state).equal('installed');
    should([...((await store.read()).get('model') ?? [])]).eql([...BODY]);
  });

  it('starts the file over when the server ignores the range and sends the whole thing', async () => {
    const caches = await interrupted();
    const store = storeOf(caches, answer(BODY, 200));
    await store.install();
    should((await store.status()).state).equal('installed');
    should([...((await store.read()).get('model') ?? [])]).eql([...BODY]);
  });

  it('only trusts a resume point that fits this file', async () => {
    const caches = await interrupted();
    const record = caches.cache.json(PROGRESS);
    const hash = record.hash as Record<string, unknown>;

    caches.cache.setJson(PROGRESS, { ...record, parts: 9 });
    should((await storeOf(caches, answer(BODY)).status()).state).equal('absent');

    caches.cache.setJson(PROGRESS, { ...record, hash: { ...hash, length: BODY.length + PART } });
    should((await storeOf(caches, answer(BODY)).status()).state).equal('absent');

    caches.cache.setJson(PROGRESS, { ...record, sha256: 'someone-else' });
    should((await storeOf(caches, answer(BODY)).status()).state).equal('absent');
  });

  it('verifies bytes already stored instead of asking for a range at the file’s end', async () => {
    const caches = new MemoryCaches();
    const store = storeOf(caches, answer(BODY));
    await store.install();
    caches.cache.entries.delete(COMPLETE);
    caches.cache.entries.delete(`${BUNDLE.keyRoot}/installed`);
    let requests = 0;
    await storeOf(caches, async () => {
      requests += 1;
      return new Response(BODY.slice());
    }).install();
    should(requests).equal(0);
    should((await store.status()).state).equal('installed');
  });
});

describe('PinnedModelStore refuses bytes that are not the pinned file', () => {
  it('deletes a file that is longer than pinned', async () => {
    const caches = new MemoryCaches();
    const longer = new Uint8Array([...BODY, 1, 2, 3, 4, 5]);
    const failure = await failureOf(storeOf(caches, answer(longer)).install());
    should(codeOf(failure)).equal('integrity');
    should((failure as Error).message).containEql('larger than the pinned file');
    should(caches.cache.keys()).eql([]);
  });

  it('keeps the finished part of a file that stopped short, so Install resumes', async () => {
    const caches = new MemoryCaches();
    const failure = await failureOf(storeOf(caches, answer(BODY.slice(0, 30))).install());
    should(codeOf(failure)).equal('network');
    should((failure as Error).message).containEql('stopped at');
    should((await storeOf(caches, answer(BODY)).status()).state).equal('partial');
  });

  it('deletes a file whose bytes hash to something else', async () => {
    const caches = new MemoryCaches();
    const wrong = BODY.slice();
    wrong[7] = (wrong[7] ?? 0) ^ 0xff;
    const failure = await failureOf(storeOf(caches, answer(wrong)).install());
    should(codeOf(failure)).equal('integrity');
    should((failure as Error).message).containEql('did not match the pinned SHA-256');
    should(caches.cache.keys()).eql([]);
    should((await storeOf(caches, answer(BODY)).status()).state).equal('absent');
  });
});

describe('PinnedModelStore reports how a request or a stream ended', () => {
  it('names a cancel, a network failure and an HTTP error apart', async () => {
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' });
    should(codeOf(await failureOf(storeOf(new MemoryCaches(), () => Promise.reject(aborted)).install()))).equal(
      'cancelled',
    );
    const offline = await failureOf(storeOf(new MemoryCaches(), () => Promise.reject(new Error('offline'))).install());
    should(codeOf(offline)).equal('network');
    should((offline as Error).message).containEql('could not be downloaded');
    should(((offline as ModelInstallError).cause as Error).message).equal('offline');
    should(
      codeOf(await failureOf(storeOf(new MemoryCaches(), async () => new Response(null, { status: 503 })).install())),
    ).equal('network');
  });

  it('calls a stream that dies because the person cancelled a cancel, not a failure', async () => {
    const controller = new AbortController();
    const store = storeOf(new MemoryCaches(), async () => {
      controller.abort();
      return droppedAfter(BODY.slice(0, 4), new Error('stream cut'));
    });
    should(codeOf(await failureOf(store.install({ signal: controller.signal })))).equal('cancelled');

    const named = storeOf(new MemoryCaches(), async () =>
      droppedAfter(BODY.slice(0, 4), Object.assign(new Error('x'), { name: 'AbortError' })),
    );
    should(codeOf(await failureOf(named.install()))).equal('cancelled');
  });

  it('does not start when the signal has already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let requests = 0;
    const store = storeOf(new MemoryCaches(), async () => {
      requests += 1;
      return new Response(BODY.slice());
    });
    should(codeOf(await failureOf(store.install({ signal: controller.signal })))).equal('cancelled');
    should(requests).equal(0);
  });
});

describe('PinnedModelStore reads an installed bundle back', () => {
  const installed = async (): Promise<{ caches: MemoryCaches; store: PinnedModelStore }> => {
    const caches = new MemoryCaches();
    const store = storeOf(caches, answer(BODY));
    await store.install();
    return { caches, store };
  };

  it('returns every file by role, byte for byte', async () => {
    const { store } = await installed();
    const files = await store.read();
    should([...files.keys()]).eql(['model']);
    should([...(files.get('model') ?? [])]).eql([...BODY]);
  });

  it('refuses a bundle that is not installed, naming it', async () => {
    const failure = await failureOf(storeOf(new MemoryCaches(), answer(BODY)).read());
    should(codeOf(failure)).equal('not-installed');
    should((failure as Error).message).containEql('Test model is not installed on this device');
  });

  it('refuses bytes that changed on disk since they were installed, or a part that went missing', async () => {
    const { caches, store } = await installed();
    const part = `${BUNDLE.keyRoot}/model/part-0001`;
    const original = caches.cache.entries.get(part) ?? new Uint8Array();
    const tampered = original.slice();
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    caches.cache.entries.set(part, tampered);
    const failure = await failureOf(store.read());
    should(codeOf(failure)).equal('integrity');
    should((failure as Error).message).containEql('changed on this device since it was installed');

    caches.cache.entries.delete(part);
    should(codeOf(await failureOf(store.read()))).equal('integrity');

    caches.cache.entries.set(part, new Uint8Array(0));
    should(codeOf(await failureOf(store.read()))).equal('integrity');

    caches.cache.entries.set(part, new Uint8Array([...original, 1]));
    should(codeOf(await failureOf(store.read()))).equal('integrity');
  });

  it('removes the whole cache', async () => {
    const { caches, store } = await installed();
    await store.remove();
    should(caches.deleted).eql([BUNDLE.cache]);
  });
});
