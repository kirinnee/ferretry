import { describe, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { NEWER_FILE_WORDS } from '@ferretry/kernel/contract';
import { StoreDamagedError, type WorkerDb } from '@ferretry/kernel/worker-db';
import { testHost } from '@ferretry/kernel/testing';
import roundsDaemon from '../../../rounds/daemon/index.ts';
import loopsDaemonAsBuilt, { loopsDaemon } from '../../daemon/index.ts';
import { lazyDb } from '../../daemon/lib/lazy-db.ts';

/** A database that cannot be opened is a typed answer to every call, never an empty loop list. */

const dead = (error: unknown) => lazyDb(Promise.reject(error) as Promise<WorkerDb>);

describe('the database could not be opened', () => {
  test('a failed open answers `failed` to a read, a page and a write, and closing it is quiet', async () => {
    const db = dead(new Error('no worker'));
    for (const answer of [
      await db.read('SELECT 1', []),
      await db.page('SELECT 1 LIMIT 1', []),
      await db.mutate({ caller: 'c', requestId: 'r', payload: {}, statements: [], changes: [] } as never),
    ])
      expect(answer).toEqual({ ok: false, error: { kind: 'failed', message: 'no worker' } });
    await db.close();
    expect(db.health().state).toBe('restarting');
    expect(db.inflight()).toBe(0);
  });

  test('a failure that is not an Error is told as text, and a damaged file is told as damage', async () => {
    expect(await dead('plain').read('SELECT 1', [])).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'plain' },
    });
    const damaged = await dead(new StoreDamagedError({ kind: 'corrupt' } as never)).read('SELECT 1', []);
    expect(damaged.ok).toBe(false);
    expect(damaged.ok ? '' : damaged.error.kind).toBe('damaged');
  });

  test('the daemon as the host builds it opens the kernel worker; a read answers 200 with an empty page', async () => {
    const gate = new StandInAdmission(() => ownerStanding());
    const host = await testHost({
      plugins: [loopsDaemonAsBuilt, roundsDaemon],
      gate,
      fakes: { ferrets: new FakeFerrets() },
    });
    const answer = await host.request('GET', '/v1/loops', {});
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body as string)).toEqual({ rows: [], nextCursor: null, halted: null });
    await host.stop();
    expect(typeof loopsDaemon).toBe('function');
  });

  test('when the worker cannot start, a read answers 503 rather than an empty list', async () => {
    const gate = new StandInAdmission(() => ownerStanding());
    const cannotStart = loopsDaemon(() => Promise.reject(new Error('no worker')));
    const host = await testHost({ plugins: [cannotStart, roundsDaemon], gate, fakes: { ferrets: new FakeFerrets() } });
    const answer = await host.request('GET', '/v1/loops', {});
    expect(answer.status).toBe(503);
    await host.stop();
  });

  const answerFor = async (reason: 'schema' | 'io', sentence: string): Promise<{ status: number; body: string }> => {
    const gate = new StandInAdmission(() => ownerStanding());
    const damaged = loopsDaemon(() =>
      Promise.reject(new StoreDamagedError({ file: 'loops.sqlite', reason, sentence })),
    );
    const host = await testHost({ plugins: [damaged, roundsDaemon], gate, fakes: { ferrets: new FakeFerrets() } });
    const answer = await host.request('GET', '/v1/loops', {});
    await host.stop();
    return { status: answer.status, body: String(answer.body) };
  };

  test('a file another version wrote answers 503 with the "changed by another version" words, not "(damaged)"', async () => {
    const answer = await answerFor('schema', NEWER_FILE_WORDS);
    expect(answer.status).toBe(503);
    expect(answer.body).toContain(NEWER_FILE_WORDS);
    expect(answer.body).not.toContain('(damaged)');
  });

  test('a truly damaged file keeps the old words', async () => {
    const answer = await answerFor('io', 'loops.sqlite could not be read');
    expect(answer.status).toBe(503);
    expect(answer.body).toContain('the loops database could not answer (damaged)');
    expect(answer.body).not.toContain(NEWER_FILE_WORDS);
  });
});
