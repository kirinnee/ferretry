import { describe, expect, test } from 'bun:test';
import type { HookDecision } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import { NamesFile, StartDecide, type StartDecideInput, StartRefusalCodeSchema } from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../../contract/testing/index.ts';
import manifest from '../../../../manifest.ts';
import { host } from './route-fixture.ts';

/**
 * A `start.decide` taker may refuse a start with a code from Ferrets' CLOSED list (`unservable_model`: the model cannot
 * give what the start asked for, e.g. fast mode). It is answered before the first write, the name goes back, and the
 * route answers today's `409 unservable_model`. A code outside the list is a plain `refused`.
 */

/** A fake taker with the id of a harness plugin; `answer` decides, `seen` records every input it was asked. */
const taker = (answer: (input: StartDecideInput) => unknown, seen: StartDecideInput[] = []) =>
  implementDaemon(
    definePlugin({
      id: 'codex',
      title: 'Codex (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: StartDecide }] },
    }),
    {
      build: () => ({
        hooks: {
          'start.decide': (input: StartDecideInput) => {
            seen.push(input);
            return answer(input) as HookDecision;
          },
        },
      }),
    },
  );

let sequence = 0;
const start = async (h: TestHost, body: Record<string, unknown>) => {
  sequence += 1;
  return await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': `decide-${sequence}` },
    body: { folder: '/work/a', ...body },
  });
};
const fastNeedsOpus = (input: StartDecideInput): unknown =>
  input.fast === true && input.model !== 'opus-5'
    ? { allow: false, reason: `${input.model} has no fast mode`, code: 'unservable_model' }
    : { allow: true };
const fresh = async (answer: (input: StartDecideInput) => unknown, seen?: StartDecideInput[]) =>
  await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [taker(answer, seen)] });
const written = (h: TestHost): string[] => [...h.state('ferrets').files.keys()].sort();

describe('a start.decide refusal carrying a code', () => {
  test('(no guarantees row) a fast start on a model without fast mode is refused 409 unservable_model and writes nothing', async () => {
    const runner = new FakeRunner();
    const h = await host([], { harness: new FakeHarness(), runner, plugins: [taker(fastNeedsOpus)] });
    const before = written(h);
    const refused = await start(h, { name: 'wren', model: 'claude-haiku-5-5', fast: true });
    expect(refused.status).toBe(409);
    expect(refused.json<{ code: string }>().code).toBe('unservable_model');
    expect(refused.body).toContain('claude-haiku-5-5 has no fast mode');
    // The name ledger is the one file a start touches before it asks (the claim); the refusal empties it again.
    expect(written(h).filter(file => file !== 'names.json')).toEqual(before);
    expect(JSON.parse(h.state('ferrets').raw(NamesFile) ?? '{"claims":[]}')).toMatchObject({ claims: [] });
    expect((await h.request('GET', '/v1/ferrets')).json<unknown[]>()).toEqual([]);
    expect(runner.starts).toBe(0);
  });

  test('(no guarantees row) the refused start gives its name back, so the same name starts at once', async () => {
    const h = await fresh(fastNeedsOpus);
    expect((await start(h, { name: 'wren', model: 'claude-haiku-5-5', fast: true })).status).toBe(409);
    const claims = JSON.parse(h.state('ferrets').raw(NamesFile) ?? '{"claims":[]}') as { claims: unknown[] };
    expect(claims.claims).toEqual([]);
    expect((await start(h, { name: 'wren', model: 'opus-5', fast: true })).status).toBeLessThan(300);
  });

  test('(no guarantees row) a fast start on a model that has fast mode is not refused', async () => {
    const h = await fresh(fastNeedsOpus);
    const answer = await start(h, { model: 'opus-5', fast: true });
    expect(answer.status).toBe(201);
  });

  test('E-266 a fast start the taker cannot verify goes on WITHOUT fast: 201, the reason in the answer, the taker asked again with Fast explicitly off', async () => {
    const note = "Started without Fast: gpt-x isn't listed as supporting it on this login.";
    const seen: StartDecideInput[] = [];
    const h = await fresh(
      input => (input.fast === true ? { allow: false, reason: note, code: 'fast_unverified' } : { allow: true }),
      seen,
    );
    const answer = await start(h, { name: 'wren', model: 'gpt-x', fast: true });
    expect(answer.status).toBe(201);
    expect(answer.json<{ notice?: string }>().notice).toBe(note);
    expect(seen.map(input => input.fast)).toEqual([true, false]);
    expect([...h.state('ferrets').files.values()].some(raw => String(raw).includes('"fast":true'))).toBe(false);
    // A start that did not ask for fast carries no notice.
    expect((await start(h, { name: 'tern', model: 'gpt-x' })).json<object>()).not.toHaveProperty('notice');
  });

  test('E-266 an unservable_model refusal (a verified no, and every Claude answer) is still refused, never downgraded', async () => {
    const h = await fresh(fastNeedsOpus);
    const refused = await start(h, { name: 'wren', model: 'claude-haiku-5-5', fast: true });
    expect(refused.status).toBe(409);
    expect(refused.json<{ code: string }>().code).toBe('unservable_model');
  });

  test('(no guarantees row) a code outside the closed list reads as a plain refused, never passed through', async () => {
    const h = await fresh(() => ({ allow: false, reason: 'no thanks', code: 'teapot' }));
    const refused = await start(h, {});
    expect(refused.status).toBe(409);
    expect(refused.json<{ code: string }>().code).toBe('refused');
  });

  test('(no guarantees row) a code that is not a string reads as refused (the closed list rejects it; the kernel tests pin the host drop)', async () => {
    const h = await fresh(() => ({ allow: false, reason: 'no thanks', code: { unservable_model: true } }));
    const refused = await start(h, {});
    expect(refused.json<{ code: string }>().code).toBe('refused');
  });

  test('(no guarantees row) the closed list declares unservable_model and fast_unverified and nothing else', () => {
    expect(StartRefusalCodeSchema.options).toEqual(['unservable_model', 'fast_unverified']);
    expect(StartRefusalCodeSchema.safeParse('teapot').success).toBe(false);
  });

  test('(no guarantees row) model and fast reach the taker only when the start set them', async () => {
    const seen: StartDecideInput[] = [];
    const h = await fresh(() => ({ allow: true }), seen);
    await start(h, {});
    await start(h, { model: 'opus-5' });
    await start(h, { fast: false });
    await start(h, { model: 'opus-5', fast: true });
    const [plain, named, slow, both] = seen;
    expect(plain).not.toHaveProperty('model');
    expect(plain).not.toHaveProperty('fast');
    expect(named).toMatchObject({ model: 'opus-5' });
    expect(named).not.toHaveProperty('fast');
    expect(slow).toMatchObject({ fast: false });
    expect(slow).not.toHaveProperty('model');
    expect(both).toMatchObject({ model: 'opus-5', fast: true });
  });

  test('(no guarantees row) allowScratch reaches the taker only when the start set it, is a request fact kept out of the ferret’s files, and a relaunch asks none', async () => {
    const seen: StartDecideInput[] = [];
    const h = await fresh(() => ({ allow: true }), seen);
    await start(h, {});
    const asked = await start(h, { allowScratch: false });
    await start(h, { allowScratch: true });
    const [plain, ask, allowed] = seen;
    expect(plain).not.toHaveProperty('allowScratch');
    expect(ask).toMatchObject({ allowScratch: false });
    expect(allowed).toMatchObject({ allowScratch: true });
    const id = asked.json<{ id: string }>().id;
    for (const [file, text] of h.state('ferrets').files)
      if (file.includes(id)) expect(String(text)).not.toContain('allowScratch');
    await h.request('POST', `/v1/ferrets/${id}/stop`, { body: {} });
    await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });
    for (const input of seen.filter(each => each.by === 'resume')) expect(input).not.toHaveProperty('allowScratch');
  });

  test('(no guarantees row) the start.decide offer sets no timeout of its own: a start waits the kernel default, not 15 s', () => {
    const offer = manifest.hooks?.offers?.find(candidate => candidate.hook.name === StartDecide.name);
    expect(offer).toBeDefined();
    expect(offer).not.toHaveProperty('timeoutMs');
  });

  test('(no guarantees row) a resume refused with unservable_model is 409 unservable_model; an unknown code is a plain refused', async () => {
    let code: string | undefined;
    const seen: StartDecideInput[] = [];
    const h = await fresh(
      input =>
        input.by === 'resume' && code !== undefined ? { allow: false, reason: 'not now', code } : { allow: true },
      seen,
    );
    const id = (await start(h, { name: 'wren' })).json<{ id: string }>().id;
    await h.request('POST', `/v1/ferrets/${id}/stop`, { body: {} });
    code = 'unservable_model';
    const refused = await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} });
    expect(refused.status).toBe(409);
    expect(refused.json<{ code: string }>().code).toBe('unservable_model');
    code = 'teapot';
    expect((await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).json<{ code: string }>().code).toBe(
      'refused',
    );
    // A resume relaunches what was recorded: it names no model and asks for no fast mode, as today's resume judged none
    // (rebuild-ref daemon/src/lib/session/resume/service.ts has no fast check; the only judgement is bin/fyd.ts:2691).
    const resumes = seen.filter(input => input.by === 'resume');
    expect(resumes.length).toBeGreaterThan(0);
    for (const input of resumes) {
      expect(input).not.toHaveProperty('model');
      expect(input).not.toHaveProperty('fast');
    }
  });
});

describe('a start that names a task asks its taker first (start.decide carries the card)', () => {
  const refuseTask = (input: StartDecideInput): unknown =>
    input.card === 'F2' ? { allow: false, reason: 'F2 is blocked by F1' } : { allow: true };

  test('a start naming F2 is refused before any write or launch, and the taker saw the card', async () => {
    const runner = new FakeRunner();
    const seen: StartDecideInput[] = [];
    const h = await host([], { harness: new FakeHarness(), runner, plugins: [taker(refuseTask, seen)] });
    const before = written(h);
    const refused = await start(h, { name: 'wren', task: 'F2' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain('F2 is blocked by F1');
    expect(seen.map(input => input.card)).toEqual(['F2']);
    expect(written(h).filter(file => file !== 'names.json')).toEqual(before);
    expect((await h.request('GET', '/v1/ferrets')).json<unknown[]>()).toEqual([]);
    expect(runner.starts).toBe(0);
  });

  test('a start naming another task, and one naming none, still start; the second carries no card', async () => {
    const seen: StartDecideInput[] = [];
    const h = await fresh(refuseTask, seen);
    expect((await start(h, { name: 'wren', task: 'F1' })).status).toBe(201);
    expect((await start(h, { name: 'tern' })).status).toBe(201);
    expect(seen.map(input => input.card)).toEqual(['F1', undefined]);
  });
});
