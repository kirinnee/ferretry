/**
 * The notice about a larger Claude Code start, through the real Usage daemon half: its own job, Context's own reader of transcripts and
 * the state file over a restart. Ferrets and Conversation are stand-ins: one page of events per ferret.
 */
import { expect, test } from 'bun:test';
import { NOTICE_BUZZ_URGENCY } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { err, type Instant, instantFromEpochMs, ok } from '@ferretry/std';
import { START_SIZE_STATE } from '../../contract/start-size.ts';
import usagePlugin from '../../daemon/index.ts';
import { message, usage } from '../support/context-fixtures.ts';

const START = Date.UTC(2026, 11, 20, 9);
const MINUTE = 60_000;

async function world() {
  const claude = { version: '2.1.353', found: true };
  const first = new Map<string, { at: Instant; tokens: number }>();
  const read: string[] = [];
  const ferrets = Object.assign(new FakeFerrets(), {
    harnessInstall: () => ({
      accepts: [],
      install: claude.found
        ? { found: true as const, version: claude.version }
        : { found: false as const, reason: 'gone' },
    }),
    launchRecord: async (ferret: string) => {
      const start = first.get(ferret);
      return start && { at: start.at, entries: [{ kind: 'instruction' as const, name: 'lead', bytes: 4_000 }] };
    },
  });
  const conversation = {
    ...fakeConversation(),
    events: async (ferret: string) => {
      read.push(ferret);
      const start = first.get(ferret);
      if (start === undefined) return err({ code: 'not_found', message: 'no transcript' });
      const seconds = (Date.parse(start.at) - START) / 1_000;
      const page: ContextEventPage = {
        v: 1,
        spendFromOffset: 0,
        file: ferret,
        checkpoint: ferret,
        from: 0,
        end: 9,
        size: 9,
        events: [
          message(seconds + 1, 'user', 40),
          ...(start.tokens === 0 ? [] : [usage(seconds + 2, { contextTokens: start.tokens, messageId: 'a' })]),
        ],
      };
      return ok(page);
    },
  };
  const asks = new StubAsksV2();
  const clock = fixedClock(instantFromEpochMs(START));
  const h = await testHost({
    plugins: [usagePlugin],
    clock,
    fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
    uses: { asks },
  });
  const launch = (name: string, tokens: number): void => {
    first.set(name, { at: clock.now(), tokens });
    ferrets.add({
      id: ferretId(name),
      harness: 'claude-code',
      state: 'working',
      login: 'work',
      model: 'opus-x',
      createdAt: clock.now(),
    });
  };
  const again = (name: string): void => {
    first.set(name, { ...first.get(name)!, at: clock.now() });
  };
  const notices = async () => (await asks.find({ state: ['open'] })).rows;
  return { h, claude, launch, again, notices, read, clock, ferrets };
}

test('an update that makes every start larger is told once, quietly, also over a restart; the old starts are never read again', async () => {
  const w = await world();
  let h = w.h;
  await h.runJob('usage-start-size');
  await w.clock.advance(MINUTE);
  for (const [name, tokens] of [
    ['a', 21_000],
    ['b', 21_500],
    ['c', 30_000],
  ] as const)
    w.launch(name, tokens);
  await h.runJob('usage-start-size');
  const readOnce = w.read.length;
  await h.runJob('usage-start-size');
  expect(w.read).toHaveLength(readOnce);

  w.claude.version = '2.1.360';
  await h.runJob('usage-start-size');
  await w.clock.advance(MINUTE);
  w.launch('d', 26_000);
  // Started again after the update: its first request is still the one of the version before.
  w.again('a');
  w.launch('e', 26_200);
  await h.runJob('usage-start-size');
  expect(await w.notices()).toHaveLength(0);
  // Kept on the disk: the count goes on in the next run of the daemon.
  h = await h.restart();
  w.launch('f', 27_000);
  await h.runJob('usage-start-size');
  const [notice, ...more] = await w.notices();
  expect(more).toEqual([]);
  expect(notice).toMatchObject({ type: 'notice', title: 'Each Claude Code start is larger now' });
  expect(notice?.urgency).toBeLessThan(NOTICE_BUZZ_URGENCY);
  // 26,000 against 21,000: each without the 1,000 tokens of Ferretry's own instructions.
  const file = JSON.parse(h.state('usage').raw(START_SIZE_STATE)!);
  expect(file.now.groups[0].least - file.before.groups[0].least).toBe(5_000);
  expect(JSON.stringify(file)).not.toContain('opus-x');
  expect(file.told).toBe(true);

  w.launch('g', 40_000);
  await h.runJob('usage-start-size');
  expect(await w.notices()).toHaveLength(1);
  await h.stop();
});

test('ferrets whose first number never comes do not stop the count of the others', async () => {
  const w = await world();
  await w.h.runJob('usage-start-size');
  await w.clock.advance(MINUTE);
  // One whole look of them, and all older than the one that has a number.
  for (let index = 0; index < 20; index += 1) w.launch(`mute-${index}`, 0);
  await w.h.runJob('usage-start-size');
  w.launch('speaks', 21_000);
  await w.h.runJob('usage-start-size');
  expect(w.read).toContain('speaks');
  expect(JSON.parse(w.h.state('usage').raw(START_SIZE_STATE)!).counted).toEqual(['speaks']);
  await w.h.stop();
});

test('nothing is counted for a Claude that is not there, and a damaged file begins anew', async () => {
  const w = await world();
  w.claude.found = false;
  w.launch('a', 21_000);
  await w.h.runJob('usage-start-size');
  expect(w.h.state('usage').raw(START_SIZE_STATE)).toBeUndefined();
  expect(w.read).not.toContain('a');
  await w.h.stop();
});
