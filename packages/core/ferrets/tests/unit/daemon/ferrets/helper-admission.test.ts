import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { afterAll, expect, test } from 'bun:test';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import {
  FerretFiles,
  FerretsPort,
  FerretTokensFile,
  StartDecide,
  type StartDecideInput,
} from '../../../../contract/index.ts';
import { DECIDE_ASK_TIMEOUT_MS } from '../../../../contract/hooks/decide-timeout.ts';
import { FakeHarness, FakeRunner, ferretId } from '../../../../contract/testing/index.ts';
import { HELPER_ADMISSION_ANSWERER } from '../../../../daemon/lib/ferrets/helper-admission.ts';
import { fakePacks, host as plainHost, portConsumer, record } from './route-fixture.ts';

/**
 * RULING #43: a helper's admission is Packs' OWN answer on the kernel's `start.decide`; Ferrets only consumes it. No
 * answer from Packs (absent, a hang, a throw, garbage) is 503 `helper_admission_unavailable`, never an allow.
 */

test("the answerer a helper's admission is read from is Packs' manifest id, 'packs'", () => {
  // The fake Packs in this tier and the integration tier write `'packs'` out; Packs' own tests pin its manifest id to the same literal.
  expect(HELPER_ADMISSION_ANSWERER).toBe('packs');
});

/** The route fixture with readable (empty) credential state, so a start or resume can issue a token. */
const host = async (records: Parameters<typeof plainHost>[0] = [], extra?: Parameters<typeof plainHost>[1]) => {
  // Records and the empty token file are planted on ONE boot and read back by ONE restart (not a restart each).
  const h = await plainHost([], extra);
  for (const each of records) h.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  h.state('ferrets').plant(FerretTokensFile, JSON.stringify({ format: 1, tokens: [] }));
  return await h.restart();
};

let requests = 0;
const nextRequest = () => {
  requests += 1;
  return `helper-${String(requests)}`;
};
const childStart = async (h: Awaited<ReturnType<typeof host>>) =>
  await h.request('POST', '/v1/ferrets', {
    headers: { 'x-fy-request-id': nextRequest() },
    body: { parent: 'lead', folder: '/work/child' },
  });

/** Another plugin taking `start.decide` (not Packs), answering `answer` at `priority`. */
const otherTaker = (id: string, answer: unknown, priority?: number) =>
  implementDaemon(
    definePlugin({
      id,
      title: `${id} (fake)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: StartDecide, ...(priority === undefined ? {} : { priority }) }] },
    }),
    { build: () => ({ hooks: { 'start.decide': async () => answer as never } }) },
  );

const expectUnanswered = (answer: { status: number; json: <T>() => T }) => {
  expect(answer.status).toBe(503);
  expect(answer.json<{ code: string }>().code).toBe('helper_admission_unavailable');
};

const count = async (h: Awaited<ReturnType<typeof host>>) =>
  (await h.request('GET', '/v1/ferrets')).json<unknown[]>().length;

/**
 * One booted host per kind of Packs, shared by the tests that only ask it one more start: a host costs a boot, a restart
 * and a first start, and a later start on it almost nothing. Each test reads what ITS start changed (the counts before
 * and after), never the whole host.
 */
function lane(make: () => Promise<{ readonly h: Awaited<ReturnType<typeof host>>; readonly runner: FakeRunner }>) {
  let made: ReturnType<typeof make> | undefined;
  afterAll(async () => await (await made)?.h.stop());
  return {
    get: async () => {
      made ??= make();
      return await made;
    },
  };
}
const stoppedChild = { ...record('child', 'lead'), state: 'stopped' as const };

/** No Packs at all, over a lead and a stopped child; consumers stand in to take the port as Packs and as the Warden. */
const absent = lane(async () => {
  const runner = new FakeRunner();
  const h = await host([record('lead'), stoppedChild], {
    harness: new FakeHarness(),
    runner,
    plugins: [portConsumer('packs'), portConsumer('warden')],
  });
  return { h, runner };
});

/** A Packs whose answer a test sets, over a lead and a stopped child. */
let reply: (input: StartDecideInput) => unknown = () => ({ allow: true });
const packs = fakePacks(input => reply(input));
const present = lane(async () => {
  const runner = new FakeRunner();
  const h = await host([record('lead'), stoppedChild], {
    harness: new FakeHarness(),
    runner,
    plugins: [packs.plugin, portConsumer('warden')],
  });
  return { h, runner };
});

/** What a start changed on a shared host: how many ferrets and panes it added, and what Packs was asked for it. */
const changes = async (side: typeof absent, act: (h: Awaited<ReturnType<typeof host>>) => Promise<unknown>) => {
  const { h, runner } = await side.get();
  const before = { ferrets: await count(h), starts: runner.starts, asked: packs.asked.length };
  const result = await act(h);
  return {
    h,
    result,
    added: (await count(h)) - before.ferrets,
    started: runner.starts - before.starts,
    asked: packs.asked.slice(before.asked),
  };
};
/** A child start with Packs answering `answer`. */
const asking = async (answer: typeof reply) => {
  reply = answer;
  const done = await changes(present, async h => await childStart(h));
  return { ...done, response: done.result as Awaited<ReturnType<typeof childStart>> };
};

test('G12 R-0332 helper starts fail closed when Packs is absent, including the provided port', async () => {
  const done = await changes(absent, async h => {
    const refused = await childStart(h);
    await expect(
      h
        .provided(FerretsPort, 'packs')
        .start({ folder: '/work/child', parent: ferretId('lead'), by: 'pack' }, PERSON_ORIGIN),
    ).rejects.toMatchObject({ status: 503, code: 'helper_admission_unavailable' });
    return refused;
  });
  expectUnanswered(done.result as Awaited<ReturnType<typeof childStart>>);
  expect(done.started).toBe(0);
  expect(done.added).toBe(0);
});

test("G12 R-0332 a child starts on Packs' own yes on start.decide, which saw the child with its parent", async () => {
  const done = await asking(() => ({ allow: true }));

  expect(done.response.status).toBeLessThan(300);
  expect(done.asked).toHaveLength(1);
  expect(done.asked[0]).toMatchObject({ parent: 'lead', role: 'helper', by: 'owner', folder: '/work/child' });
  expect(done.started).toBe(1);
});

test("G12 R-0332 Packs' own no refuses the child with its reason and launches nothing", async () => {
  const done = await asking(() => ({ allow: false, reason: 'the lead has as many helpers as it may' }));

  expect(done.response.status).toBeGreaterThanOrEqual(400);
  expect(done.response.status).toBeLessThan(500);
  expect(JSON.stringify(done.response.json())).toContain('the lead has as many helpers as it may');
  expect(done.started).toBe(0);
  expect(done.added).toBe(0);
});

test('G12 R-0332 a yes from any other start.decide taker never admits a child: only Packs answers for it', async () => {
  // Arrange: no Packs; a plugin that is not Packs says yes.
  const runner = new FakeRunner();
  const h = await host([record('lead')], {
    harness: new FakeHarness(),
    runner,
    plugins: [otherTaker('board', { allow: true })],
  });

  // Act + Assert
  expectUnanswered(await childStart(h));
  expect(runner.starts).toBe(0);
  await h.stop();
});

test("G12 R-0332 Packs' yes does not outvote a later taker's no, and a no asked before Packs stands", async () => {
  // Arrange: Packs admits; a lower-priority taker refuses (one host), a higher-priority one refuses (another).
  const later = await host([record('lead')], {
    harness: new FakeHarness(),
    runner: new FakeRunner(),
    plugins: [fakePacks().plugin, otherTaker('usage', { allow: false, reason: 'over budget' }, 10)],
  });
  const earlierPacks = fakePacks();
  const earlier = await host([record('lead')], {
    harness: new FakeHarness(),
    runner: new FakeRunner(),
    plugins: [earlierPacks.plugin, otherTaker('board', { allow: false, reason: 'the card is closed' }, 90)],
  });

  // Act
  const afterPacks = await childStart(later);
  const beforePacks = await childStart(earlier);

  // Assert: both are refused with the refusing taker's reason; Packs was never asked behind the earlier no.
  expect(afterPacks.status).toBeGreaterThanOrEqual(400);
  expect(afterPacks.status).toBeLessThan(500);
  expect(JSON.stringify(afterPacks.json())).toContain('over budget');
  expect(beforePacks.status).toBeGreaterThanOrEqual(400);
  expect(beforePacks.status).toBeLessThan(500);
  expect(JSON.stringify(beforePacks.json())).toContain('the card is closed');
  expect(earlierPacks.asked).toHaveLength(0);
  await later.stop();
  await earlier.stop();
});

test("G12 R-0332 a start cast to by:'resume' through the provided port is refused before start.decide, so it never skips Packs' limits", async () => {
  // Arrange: Packs admits anything, so only Ferrets' own run-time check can stop it. `by` is closed by the type only.
  reply = () => ({ allow: true });
  const done = await changes(present, async h => {
    const port = h.provided(FerretsPort);
    const cast = (by: string) =>
      port.start({ folder: '/work/child', parent: ferretId('lead'), by: by as 'pack' }, PERSON_ORIGIN);
    return [
      await cast('resume'),
      await cast('nobody'),
      await port.start({ folder: '/work/lead', by: 'resume' as 'owner' }, PERSON_ORIGIN),
    ];
  });

  // Assert: the port's own refusal shape, nothing asked, nothing written or launched.
  for (const answer of done.result as readonly (
    | { readonly ok: true }
    | { readonly ok: false; readonly error: { readonly code: string; readonly reason: string } }
  )[]) {
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.error.code).toBe('refused');
      expect(answer.error.reason).toContain('a resume is asked for through resume');
    }
  }
  expect(done.asked).toHaveLength(0);
  expect(done.started).toBe(0);
  expect(done.added).toBe(0);
});

test('G12 a lead start needs no helper admission: it starts with Packs absent', async () => {
  const done = await changes(absent, async h => {
    return await h.request('POST', '/v1/ferrets', {
      headers: { 'x-fy-request-id': 'lead' },
      body: { folder: '/work/lead' },
    });
  });

  expect((done.result as { status: number }).status).toBeLessThan(300);
});

test('G12 R-0332 a parentless role:helper start needs Packs too: 503 with Packs absent, started on its yes', async () => {
  // Arrange: no parent, only `role: 'helper'` (the owner route takes `role`; Packs' clean-up builder starts this way).
  const request = (id: string) => ({
    headers: { 'x-fy-request-id': id },
    body: { role: 'helper', folder: '/work/role' },
  });
  reply = () => ({ allow: true });

  // Act
  const refused = await changes(
    absent,
    async h => await h.request('POST', '/v1/ferrets', request('helper-role-absent')),
  );
  const admitted = await changes(
    present,
    async h => await h.request('POST', '/v1/ferrets', request('helper-role-present')),
  );

  // Assert
  expectUnanswered(refused.result as Awaited<ReturnType<typeof childStart>>);
  expect(refused.started).toBe(0);
  expect(refused.added).toBe(0);
  expect((admitted.result as { status: number }).status).toBeLessThan(300);
  expect(admitted.asked[0]).toMatchObject({ role: 'helper', folder: '/work/role' });
  expect(admitted.asked[0]?.parent).toBeUndefined();
  expect(admitted.started).toBe(1);
});

test('G12 a Warden resume of a child goes through the same admission (Packs absent: 503; present: asked, then relaunched)', async () => {
  const warden = { origin: PERSON_ORIGIN, automatic: true, actor: 'warden' } as const;
  reply = () => ({ allow: true });

  const refused = await changes(absent, async h => {
    return await h
      .provided(FerretsPort, 'warden')
      .resume(ferretId('child'), 'carry on', warden)
      .then(
        () => undefined,
        (error: unknown) => error,
      );
  });
  const resumed = await changes(
    present,
    async h => await h.provided(FerretsPort, 'warden').resume(ferretId('child'), 'carry on', warden),
  );

  expect(refused.result).toMatchObject({ status: 503, code: 'helper_admission_unavailable' });
  expect(refused.started).toBe(0);
  expect((resumed.result as { ok: boolean }).ok).toBe(true);
  expect(resumed.asked).toHaveLength(1);
  expect(resumed.asked[0]).toMatchObject({ ferret: 'child', parent: 'lead', role: 'helper', by: 'resume' });
  expect(resumed.started).toBe(1);
});

for (const [name, garbage] of [
  ["{ allow: 'yes' }", { allow: 'yes' }],
  ['{ allow: 1 }', { allow: 1 }],
  ['{}', {}],
  ['undefined', undefined],
  ['null', null],
  ["'allow'", 'allow'],
] as const) {
  test(`G12 R-0332 a Packs that answers ${name} is no answer: the child is refused 503 and nothing launches`, async () => {
    const done = await asking(() => garbage);

    expectUnanswered(done.response);
    expect(done.started).toBe(0);
    expect(done.added).toBe(0);
  });
}

test('G12 R-0332 a Packs that throws is no answer: 503 with the fixed sentence, never its own message', async () => {
  const done = await asking(() => {
    throw new Error('internal detail that must not be served');
  });

  expectUnanswered(done.response);
  expect(JSON.stringify(done.response.json())).not.toContain('internal detail');
  expect(done.started).toBe(0);
});

test("G12 R-0332 Packs' own no keeps only a string reason and a string code", async () => {
  // A no whose reason is not a string and whose code is a number.
  const done = await asking(() => ({ allow: false, reason: { nested: 'object' }, code: 7 }));

  const served = JSON.stringify(done.response.json());
  expect(done.response.status).toBeGreaterThanOrEqual(400);
  expect(done.response.status).toBeLessThan(500);
  expect(served).toContain('packs refused.');
  expect(served).not.toContain('nested');
  expect(done.started).toBe(0);
});

/** The hook's bound runs on the driven clock too: wind it past the bound instead of waiting the bound out in real time. */
const windPastBound = async (h: Awaited<ReturnType<typeof host>>) => {
  await h.settle();
  await h.clock.advance(DECIDE_ASK_TIMEOUT_MS + 1);
};

test('G12 R-0332 a Packs that never answers is no answer once the start.decide bound passes', async () => {
  // Arrange
  const runner = new FakeRunner();
  const packs = fakePacks(async () => await new Promise<never>(() => {}));
  const h = await host([record('lead')], { harness: new FakeHarness(), runner, plugins: [packs.plugin] });

  // Act
  const pending = childStart(h);
  while (packs.asked.length === 0) await new Promise(resolve => setImmediate(resolve));
  await windPastBound(h);
  const answer = await pending;

  // Assert
  expectUnanswered(answer);
  expect(packs.asked).toHaveLength(1);
  expect(runner.starts).toBe(0);
  expect((await h.request('GET', '/v1/ferrets')).json<unknown[]>()).toHaveLength(1);
});

test('G12 R-0332 a resume whose Packs hangs is refused at the bound, so a stop queued behind it still answers', async () => {
  // Arrange: a stopped child; its resume holds the child's queue while Packs hangs.
  const child = { ...record('child', 'lead'), state: 'stopped' as const };
  const runner = new FakeRunner();
  let asked!: () => void;
  const wasAsked = new Promise<void>(resolve => {
    asked = resolve;
  });
  const packs = fakePacks(async () => {
    asked();
    return await new Promise<never>(() => {});
  });
  const h = await host([record('lead'), child], {
    harness: new FakeHarness(),
    runner,
    plugins: [packs.plugin, portConsumer('warden')],
  });
  const port = h.provided(FerretsPort, 'warden');

  // Act: a Warden revive waits on Packs; a stop of the same ferret queues behind it.
  const settled: string[] = [];
  const resumed = port.resume(ferretId('child'), 'carry on', {
    origin: PERSON_ORIGIN,
    automatic: true,
    actor: 'warden',
  });
  const resumeEnded = resumed.then(
    () => settled.push('resume'),
    () => settled.push('resume'),
  );
  await wasAsked;
  const stop = port.stop(ferretId('child'), 'now').then(() => settled.push('stop'));
  await windPastBound(h);

  // Assert: the resume fails closed (nothing relaunched), and the stop behind it ran only AFTER the resume ended: its
  // order proves the queue, where a single awaited microtask would prove next to nothing.
  await expect(resumed).rejects.toMatchObject({ status: 503, code: 'helper_admission_unavailable' });
  await Promise.all([resumeEnded, stop]);
  expect(settled).toEqual(['resume', 'stop']);
  expect(runner.starts).toBe(0);
});

test('G12 R-0332 only allow === true admits: an allow with extra fields still starts the child', async () => {
  const done = await asking(() => ({ allow: true, reason: 'ignored' }));

  expect(done.response.status).toBeLessThan(300);
  expect(done.started).toBe(1);
});
