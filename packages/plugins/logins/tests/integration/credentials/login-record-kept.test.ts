import { afterEach, describe, expect, test } from 'bun:test';
import type { TestHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { usageBars, usageBarText } from '../../../app/lib/logins-view.ts';
import {
  CLAUDE,
  CLAUDE_PATH,
  clearHomes,
  CODEX,
  CODEX_PATH,
  HOUR,
  NOW,
  recordWorld as world,
} from '../../support/record-world.ts';

/**
 * THE LAST READING OF A LOGIN IS KEPT (one record per login, step 1a): the real Logins half over a temporary home, made-up
 * tokens and a scripted maker. Nothing real is read and no network is touched.
 *
 * D: a daemon that starts again lists the numbers its predecessor read (before: every number was empty after a restart).
 * A: one stored number, read 9 hours ago at 96% of the 5 hours, whose window has since refilled: the page never says "96% used".
 */

afterEach(clearHomes);

describe('the last reading of a login is kept over a restart (case D)', () => {
  test('a daemon that starts again lists the 96% and 41% its predecessor read, with the time of the read', async () => {
    const w = await world();
    await w.put('work/.credentials.json', CLAUDE);
    let again: TestHost | undefined;
    try {
      expect((await w.host.request('POST', '/v1/logins/work/check', { body: {} })).status).toBe(200);
      expect(w.asked).toEqual(['/api/oauth/usage']);
      expect((await w.login(w.host, 'work'))?.usage).toMatchObject({
        fiveHour: { usedPercent: 96 },
        weekly: { usedPercent: 41 },
      });

      again = await w.host.restart();
      await again.settle();
      const after = await w.login(again, 'work');
      expect(after?.usage).toMatchObject({ fiveHour: { usedPercent: 96 }, weekly: { usedPercent: 41 } });
      expect(after?.usage.at).toBe(instantFromEpochMs(NOW));
      // The restart asked nobody: the number is the one kept.
      expect(w.asked).toEqual(['/api/oauth/usage']);
    } finally {
      await (again ?? w.host).stop();
    }
  });
});

describe('a window that refilled since the read (case A)', () => {
  test('the page says "refilled at …, not read since", never "96% used" and never a full bar', async () => {
    const w = await world();
    await w.put('work/.credentials.json', CLAUDE);
    let again: TestHost | undefined;
    try {
      await w.host.request('POST', '/v1/logins/work/check', { body: {} });
      again = await w.host.restart();
      await w.clock.advance(9 * HOUR);
      await again.settle();
      const login = await w.login(again, 'work');
      // The daemon keeps the window as it was read, with the reset that has passed: every reader can see that it is over.
      expect(login?.usage.fiveHour).toMatchObject({ usedPercent: 96 });
      const words = (usageBars(login as never, NOW + 9 * HOUR) ?? []).map(usageBarText);
      expect(words[0]).toMatch(/^5h: refilled at .+, not read since$/u);
      expect(words.join(' ')).not.toContain('96% used');
    } finally {
      await (again ?? w.host).stop();
    }
  });
});

describe('a number is not another account’s (the entry goes with its login)', () => {
  test('a login removed and added again under the same name, by a key that cannot read usage, shows no number, over a restart too', async () => {
    const w = await world();
    await w.put('work/.credentials.json', CLAUDE);
    let again: TestHost | undefined;
    try {
      await w.host.request('POST', '/v1/logins/work/check', { body: {} });
      expect((await w.login(w.host, 'work'))?.usage.fiveHour.usedPercent).toBe(96);

      w.host.setConfig('logins', {});
      await w.host.settle();
      w.answers.delete(CLAUDE_PATH);
      w.host.setConfig('logins', { work: { harness: 'claude-code', store: 'ferretry' } });
      await w.host.settle();
      await Bun.sleep(50);
      expect((await w.login(w.host, 'work'))?.usage).toMatchObject({ fiveHour: {}, weekly: {} });

      again = await w.host.restart();
      await again.settle();
      expect((await w.login(again, 'work'))?.usage).toMatchObject({ fiveHour: {}, weekly: {} });
    } finally {
      await (again ?? w.host).stop();
    }
  });

  test('a sign-in that is finished again, as another account that cannot be read, shows no number, over a restart too', async () => {
    let written: () => Promise<void> = async () => undefined;
    const w = await world({ signsIn: () => written() });
    written = () => w.put('codex/auth.json', CODEX);
    let again: TestHost | undefined;
    try {
      w.answers.set(CODEX_PATH, { rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } } });
      expect((await w.host.request('POST', '/v1/logins/sign-in', { body: { loginId: 'codex' } })).status).toBe(200);
      await w.until(
        async () => (await w.login(w.host, 'codex'))?.usage.fiveHour.usedPercent === 37,
        'the first number',
      );

      w.answers.delete(CODEX_PATH);
      expect((await w.host.request('POST', '/v1/logins/sign-in', { body: { loginId: 'codex' } })).status).toBe(200);
      await w.until(
        async () => (await w.login(w.host, 'codex'))?.usage.fiveHour.usedPercent === undefined,
        'the number of the account before goes',
      );

      again = await w.host.restart();
      await again.settle();
      expect((await w.login(again, 'codex'))?.usage).toMatchObject({ fiveHour: {}, weekly: {} });
    } finally {
      await (again ?? w.host).stop();
    }
  });
});
