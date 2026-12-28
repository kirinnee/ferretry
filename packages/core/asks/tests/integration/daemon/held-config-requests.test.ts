/**
 * The kernel's held-edit raiser against the REAL Asks daemon (a real asks.sqlite on the driven clock): what the kernel builds
 * is accepted by Asks' own schema, a Request for a held edit never expires and never says yes, the kernel is a fixed daemon part,
 * the Request is found again by its raise key, and it ends when its edit is gone.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { config } from '@ferretry/kernel/host';
import type { Needer } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { AskIdSchema, AsksPortV2, RequestRaiseSchema } from '../../../contract/v2/index.ts';
import { checkNoticeWords } from '../../../contract/testing/notice-words.ts';
import asks from '../../../daemon/index.ts';
import { HELD_CHANGE_KEY_PREFIX } from '../../../daemon/lib/topics/held-change.ts';
import { ownerAdmission } from '../../support/daemon/owner-admission.ts';

const kernel: Needer = { id: 'kernel', permissions: {}, ownedSecretReferences: () => new Set() };

let host: TestHost;
beforeAll(async () => {
  host = await testHost({
    plugins: [asks],
    gate: ownerAdmission(),
    fakes: { gate: new FakeGate() },
    everyDirectory: true,
  });
});
afterAll(async () => await host.stop());

const held = (etag: string) => ({
  id: `voice.yaml@${etag}`,
  plugin: 'voice',
  path: 'voice.yaml',
  etag,
  removal: false,
  sentences: ['raises the limit from 5 to 50'],
});

test('what the kernel builds is a Request Asks accepts: never expiring, defaulting to no yes, recommending Refuse', () => {
  const parsed = RequestRaiseSchema.parse(config.heldRequestOf(held('e1'), { ferret: 'wren' }));
  expect(parsed.request).toMatchObject({
    place: 'request',
    kind: 'loosened-limit',
    default: 'wait-for-reset',
    yes: ['allow'],
  });
  expect(parsed.round.action).toMatchObject({ type: 'choice', recommended: 'refuse' });
});

/** Waits for the row itself (the raiser works on its own turn), never a fixed time: the first answer that is not undefined, or a failure after 10 s. */
async function eventually<T>(read: () => Promise<T | undefined>): Promise<T> {
  const until = Date.now() + 10_000;
  for (;;) {
    const answer = await read();
    if (answer !== undefined) return answer;
    if (Date.now() > until) throw new Error('the Request row did not appear within 10 s');
    await Bun.sleep(10);
  }
}

test('the kernel raises one Request per held edit, finds it after a restart and ends it when the edit is gone', async () => {
  const view = host.provided(AsksPortV2, kernel);
  const edits = [held('e1')];
  const raiser = config.heldRequests({
    held: () => edits,
    onStateChange: () => () => undefined,
    asks: () => view,
    log: { debug() {}, info() {}, warn() {}, error() {}, child: () => undefined as never },
  });
  // The store opens on real time while this clock is driven: one read first, so the raiser's own calls do not time out.
  await view.find({ state: ['open'], limit: 1 });
  const stop = raiser.start();
  const key = await eventually(async () => {
    const rows = (await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows;
    return rows.length > 0 ? rows : undefined;
  });
  expect(key).toHaveLength(1);
  const id = key[0]?.id as string;
  expect(raiser.about(held('e1')).ask).toBe(id);
  expect(await view.show(id as never)).toMatchObject({
    state: 'open',
    raiseKey: expect.stringMatching(/^config-held:/u),
  });
  stop();

  // A second life of the daemon: the same edit is found by its key, nothing new is made.
  const again = config.heldRequests({
    held: () => edits,
    onStateChange: () => () => undefined,
    asks: () => view,
    log: { debug() {}, info() {}, warn() {}, error() {}, child: () => undefined as never },
  });
  again.start();
  await eventually(async () => (again.about(held('e1')).ask === id ? true : undefined));
  expect((await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows).toHaveLength(1);
  expect(again.about(held('e1')).ask).toBe(id);

  // The edit is confirmed or discarded elsewhere: a restart ends the Request.
  const third = config.heldRequests({
    held: () => [],
    onStateChange: () => () => undefined,
    asks: () => view,
    log: { debug() {}, info() {}, warn() {}, error() {}, child: () => undefined as never },
  });
  third.start();
  // One row is open until the restart ends it: wait for that row to go, not for a time.
  await eventually(async () =>
    (await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows.length === 0 ? true : undefined,
  );
  expect((await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows).toHaveLength(0);
});

test('an edit that was decided and is made again is a NEW Request: the one the daemon ended reads source-gone, the new key is `<key>.1`', async () => {
  const view = host.provided(AsksPortV2, kernel);
  const log = { debug() {}, info() {}, warn() {}, error() {}, child: () => undefined as never };
  const make = (edits: ReturnType<typeof held>[]) =>
    config.heldRequests({ held: () => edits, onStateChange: () => () => undefined, asks: () => view, log });
  await view.find({ state: ['open'], limit: 1 });
  const edit = held('again');
  const first = make([edit]);
  first.start();
  const firstId = (await eventually(async () => first.about(edit).ask)) as string;
  expect(firstId).toBeDefined();
  // Decided elsewhere: the next run's sweep ends it (the daemon ended it, its cause gone).
  make([]).start();
  await eventually(async () => ((await view.show(firstId as never))?.state === 'dismissed' ? true : undefined));
  expect(await view.show(firstId as never)).toMatchObject({ state: 'dismissed', closeReason: 'source-gone' });
  // The same edit again: a NEW Request under the next key, never the closed one.
  const second = make([edit]);
  second.start();
  const secondId = (await eventually(async () => second.about(edit).ask)) as string;
  expect(secondId).toBeDefined();
  expect(secondId).not.toBe(firstId);
  expect(await view.show(secondId as never)).toMatchObject({
    state: 'open',
    raiseKey: expect.stringMatching(/^config-held:[0-9a-f]{24}\.1$/u),
  });
});

test('the machine refuses an answer to a held change under the very prefix the kernel raises it with', () => {
  expect(HELD_CHANGE_KEY_PREFIX).toBe(config.HELD_KEY_PREFIX);
});

test('the Request for a held edit reads well with the worst input: a long path, a removal, several sentences, an unknown ferret', () => {
  const longPath = 'plugins/a-plugin-with-a-very-long-folder-name/a-configuration-file-with-a-very-long-name.yaml';
  for (const edit of [
    { ...held('e1'), path: longPath },
    { ...held('e2'), removal: true },
    {
      ...held('e3'),
      sentences: ['raises the limit from 5 to 50', 'turns voice on', 'lets any ferret use the browser'],
    },
  ]) {
    const input = config.heldRequestOf(edit, { ferret: 'mxko2u9z-c3d4b16d' });
    expect(input.title.length).toBeLessThanOrEqual(50);
    checkNoticeWords({ title: input.title, why: input.premise, context: input.context });
  }
  // A spend change says what it allows ABOVE the button: its first changes, then that nothing changes until it is allowed.
  const spend = ['trigger', 'hard'].flatMap(level =>
    ['alpha', 'beta'].map(login =>
      level === 'trigger'
        ? `Login ${login}: no new ferrets start once $50.00 a day is spent (was $5.00)`
        : `Login ${login}: everything on it stops once $100.00 a week is spent (was $10.00)`,
    ),
  );
  const budget = config.heldRequestOf({ ...held('e4'), path: 'usage.yaml', sentences: spend }, { ferret: 'wren' });
  expect(RequestRaiseSchema.parse(budget).premise).toBe(budget.premise);
  expect(budget.premise.split('\n')).toEqual([
    'Login alpha: no new ferrets start once $50.00 a day is spent (was $5.00).',
    'Login beta: no new ferrets start once $50.00 a day is spent (was $5.00).',
    'Login alpha: everything on it stops once $100.00 a week is spent (was $10.00).',
    'and 1 more, listed below.',
    'Nothing changes until you allow it.',
  ]);
  expect(budget.round.action.why).toBe('Allow it only if you meant it.');
  checkNoticeWords({ title: budget.title, why: budget.premise, context: budget.context });
  // Three changes of the greatest length (a long login id, the widest amounts): none fits a line, so none is cut: they are counted.
  const widest = ['a', 'b', 'c'].map(
    letter =>
      `Login ${letter.repeat(60)}-long-login-name: everything on it stops once $99999999999.99 a week is spent (was $88888888888.88)`,
  );
  const longest = config.heldRequestOf({ ...held('e5'), path: 'usage.yaml', sentences: widest }, { ferret: 'wren' });
  expect(RequestRaiseSchema.parse(longest).premise).toBe(longest.premise);
  expect(longest.premise).toBe('3 changes, listed below.\nNothing changes until you allow it.');
  expect(longest.context).toContain(widest[0] as string);
  checkNoticeWords({ title: longest.title, why: longest.premise, context: longest.context });
  // Three that fit are shown whole, amounts included, however wide the amounts.
  const wide = ['a', 'b', 'c'].map(
    letter => `Login ${letter}: everything on it stops once $99999999999.99 a week is spent (was $88888888888.88)`,
  );
  const fitting = config.heldRequestOf({ ...held('e6'), path: 'usage.yaml', sentences: wide }, { ferret: 'wren' });
  expect(RequestRaiseSchema.parse(fitting).premise).toBe(fitting.premise);
  expect(fitting.premise.split('\n').slice(0, 3)).toEqual(wide.map(line => `${line}.`));
  checkNoticeWords({ title: fitting.title, why: fitting.premise, context: fitting.context });
  expect(config.heldRequestOf({ ...held('e1'), path: longPath }).title).toBe('Allow a change to a settings file?');
});

test('a held change that cannot be allowed here is RAISED through the real Asks and stands in the Requests (never a refused Request)', async () => {
  const view = host.provided(AsksPortV2, kernel);
  const cannot = {
    ...held('c1'),
    path: 'mcp/x.yaml',
    sentences: [
      'a new MCP server will start “x” (a value is hidden. This holds something that looks like a key, so you cannot allow it here. Open mcp/x.yaml and add it yourself.)',
    ],
  };
  // Asks' own schema accepts what the kernel builds for it: two options, and a yes that is one of them.
  const parsed = RequestRaiseSchema.parse(config.heldRequestOf(cannot, { ferret: 'wren' }));
  expect(parsed.round.action).toMatchObject({ type: 'choice' });
  const log = { debug() {}, info() {}, warn() {}, error() {}, child: () => undefined as never };
  const edits = [cannot];
  const raiser = config.heldRequests({
    held: () => edits,
    onStateChange: () => () => undefined,
    asks: () => view,
    log,
  });
  await view.find({ state: ['open'], limit: 1 });
  const stop = raiser.start();
  const rows = await eventually(async () => {
    const found = (await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows;
    return found.length > 0 ? found : undefined;
  });
  expect(rows.length).toBeGreaterThan(0);
  // The raiser notes its Request just after the row is there: that one is open, and is one of the rows Asks lists.
  const ask = AskIdSchema.parse(await eventually(async () => raiser.about(cannot).ask));
  expect(await view.show(ask)).toMatchObject({ state: 'open' });
  const open = (await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows;
  expect(open.map(row => row.id)).toContain(ask);
  stop();
  // Left clean for the rows after it: the edit goes, the Request ends.
  const gone = config.heldRequests({ held: () => [], onStateChange: () => () => undefined, asks: () => view, log });
  const stopGone = gone.start();
  await eventually(async () =>
    (await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows.length === 0 ? true : undefined,
  );
  stopGone();
});
