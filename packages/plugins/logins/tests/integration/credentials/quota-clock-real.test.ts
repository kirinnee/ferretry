import { afterEach, describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { LoginChanged } from '../../../contract/index.ts';
import { CLAUDE, CLAUDE_PATH, clearHomes, HOUR, NOW, recordWorld } from '../../support/record-world.ts';

/**
 * THE QUOTA CLOCK IN THE REAL LOGINS HALF: the refresher's own job over real sign-in files with made-up keys and a scripted maker.
 * Two things are counted in every row: what the maker was asked and with which key, and every program the daemon tried to start
 * (Ferretry renews only by starting the harness, so no program started and no other address asked is no renewal).
 */
afterEach(clearHomes);

const MIN = 60_000;
const key = (name: string, expiresAt = NOW + 72 * HOUR) => ({
  claudeAiOauth: { ...CLAUDE.claudeAiOauth, accessToken: `${name}-TESTONLY`, expiresAt },
});
const owned = { harness: 'claude-code', store: 'ferretry' } as const;

async function world(logins: Readonly<Record<string, unknown>>) {
  const w = await recordWorld({ logins });
  let host = w.host;
  const minutes = async (count: number) => {
    for (let gone = 0; gone < count; gone += 1) {
      await w.clock.advance(MIN);
      await host.runJob('logins.health');
    }
  };
  return {
    ...w,
    minutes,
    pass: async () => await host.runJob('logins.health'),
    restart: async () => {
      host = await host.restart();
      await host.settle();
    },
    now: () => host,
    stop: async () => await host.stop(),
    asks: (name: string) => w.bearers.filter(bearer => bearer === `Bearer ${name}-TESTONLY`).length,
  };
}

describe('every login is read about every 15 minutes, also while it rests', () => {
  test('not at 14 minutes, at 15 yes, and a restart in between forgets nothing and asks nobody early', async () => {
    const w = await world({ work: owned });
    try {
      await w.put('work/.credentials.json', key('work'));
      await w.pass();
      expect(w.asks('work')).toBe(1);
      await w.minutes(8);
      await w.restart();
      await w.minutes(6);
      expect(w.asks('work')).toBe(1);
      await w.minutes(1);
      expect(w.asks('work')).toBe(2);
      expect((await w.login(w.now(), 'work'))?.usage.at).toBe(instantFromEpochMs(NOW + 15 * MIN));
      expect(w.started).toEqual([]);
    } finally {
      await w.stop();
    }
  });

  test('a login switched off, the terminal’s own sign-in and a login whose key has run out are never asked, and nothing is renewed', async () => {
    const w = await world({
      work: owned,
      off: { ...owned, disabled: { reason: 'resting' } },
      rests: owned,
      own: { harness: 'claude-code', store: 'host' },
      linked: owned,
    });
    try {
      await w.put('work/.credentials.json', key('work'));
      await w.put('off/.credentials.json', key('off'));
      await w.put('rests/.credentials.json', key('rests', NOW - HOUR));
      await w.putOwn(key('own'));
      // A login of Ferretry's whose file is a link to the terminal's: the key behind it is the terminal's all the same.
      await w.linkToOwn('linked');
      await w.minutes(90);
      expect({ off: w.asks('off'), rests: w.asks('rests'), own: w.asks('own') }).toEqual({ off: 0, rests: 0, own: 0 });
      expect(w.asks('work')).toBe(6);
      expect(w.bearers).toHaveLength(6);
      expect(w.started).toEqual([]);
    } finally {
      await w.stop();
    }
  });

  test('a key that runs out while the login rests ends its reads, and the last number stays with its time', async () => {
    const w = await world({ work: owned });
    try {
      await w.put('work/.credentials.json', key('work', NOW + 40 * MIN));
      await w.minutes(180);
      // Read in minutes 1, 16 and 31: at 46 its key had run out.
      expect(w.asks('work')).toBe(3);
      const login = await w.login(w.now(), 'work');
      expect(login?.status.word).toBe('refresh_due');
      expect(login?.usage).toMatchObject({ weekly: { usedPercent: 41 }, at: instantFromEpochMs(NOW + 31 * MIN) });
      expect(w.started).toEqual([]);
    } finally {
      await w.stop();
    }
  });

  test('a ferret that renewed the key brings the reads back within a minute, and the pages are told once', async () => {
    const w = await world({ rests: owned });
    const told = () => w.now().published.filter(each => each.event === LoginChanged.name).length;
    try {
      await w.put('rests/.credentials.json', key('rests', NOW - HOUR));
      await w.minutes(30);
      const before = told();
      await w.put('rests/.credentials.json', key('renewed'));
      await w.minutes(1);
      expect(w.asks('renewed')).toBe(1);
      expect(told()).toBe(before + 1);
      await w.minutes(20);
      expect(told()).toBe(before + 1);
    } finally {
      await w.stop();
    }
  });

  test('a maker that says "too often" is left alone as long as it says', async () => {
    const w = await world({ work: owned });
    try {
      await w.put('work/.credentials.json', key('work'));
      const good = w.answers.get(CLAUDE_PATH);
      w.answers.set(CLAUDE_PATH, () => new Response('{}', { status: 429, headers: { 'retry-after': '1500' } }));
      await w.minutes(25);
      expect(w.asks('work')).toBe(1);
      w.answers.set(CLAUDE_PATH, good);
      await w.minutes(1);
      expect(w.asks('work')).toBe(2);
      expect((await w.login(w.now(), 'work'))?.usage.weekly.usedPercent).toBe(41);
    } finally {
      await w.stop();
    }
  });

  test('a person’s Check now and the clock in one minute are one request', async () => {
    const w = await world({ work: owned });
    try {
      await w.put('work/.credentials.json', key('work'));
      await Promise.all([w.pass(), w.now().request('POST', '/v1/logins/work/check', { body: {} })]);
      await w.pass();
      expect(w.asks('work')).toBe(1);
    } finally {
      await w.stop();
    }
  });
});
