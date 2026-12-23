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
import { AsksPortV2, RequestRaiseSchema } from '../../../contract/v2/index.ts';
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
  await Bun.sleep(100);
  const key = (await view.find({ keyPrefix: 'config-held:', state: ['open'], limit: 10 })).rows;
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
  await Bun.sleep(100);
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
  await Bun.sleep(100);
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
  await Bun.sleep(100);
  const firstId = first.about(edit).ask as string;
  expect(firstId).toBeDefined();
  // Decided elsewhere: the next run's sweep ends it (the daemon ended it, its cause gone).
  make([]).start();
  await Bun.sleep(100);
  expect(await view.show(firstId as never)).toMatchObject({ state: 'dismissed', closeReason: 'source-gone' });
  // The same edit again: a NEW Request under the next key, never the closed one.
  const second = make([edit]);
  second.start();
  await Bun.sleep(100);
  const secondId = second.about(edit).ask as string;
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
  expect(config.heldRequestOf({ ...held('e1'), path: longPath }).title).toBe('Allow a change to a settings file?');
});
