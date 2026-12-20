import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import { type LoginAccount, PERSON_ORIGIN } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService, type FerretsPorts } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';

/**
 * A RESUME asks the login's account ids (`LoginKind.account`) so a harness can make the conversation that account's own
 * (a move onto another Claude login); a START has no conversation to compare, so nothing is read. Two ids and nothing else.
 */

const ACCOUNT: LoginAccount = { accountUuid: 'acct-1', organizationUuid: 'org-1' };

/** A harness whose resume continues a COPY under another id, as Claude Code's account move does. */
class CopyingHarness extends FakeHarness {
  override async resume(...args: Parameters<FakeHarness['resume']>) {
    const started = await super.resume(...args);
    return started.ok ? ok({ ...started.value, harnessConversation: 'copy-1' }) : started;
  }
}

function fixture(loginAccount?: FerretsPorts['loginAccount'], harness: FakeHarness = new FakeHarness('claude-code')) {
  const runner = new FakeRunner();
  let next = 0;
  const ports: FerretsPorts = {
    now: () => T0,
    newId: () => {
      next += 1;
      return ferretId(`f${next}`);
    },
    newName: taken => {
      for (let n = 1; ; n += 1) if (!taken(`fern${n}`)) return `fern${n}`;
    },
    save: async () => {},
    saveTokens: async () => {},
    harness: key => (key === harness.key ? harness : undefined),
    harnessKeys: () => [harness.key],
    runner: () => runner,
    decide: async () => ({ allow: true }),
    launchParts: () => [{ parts: async () => [] }],
    sitrepSources: () => [],
    instructions: () => [],
    folder: path => ok(fenced(path)),
    changed: () => {},
    ...(loginAccount === undefined ? {} : { loginAccount }),
    vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
    asks: NO_ASKS,
  };
  return { harness, service: new FerretsService(new FerretRegistry([]), new FerretTokenDirectory(), ports) };
}

const begin = async (f: ReturnType<typeof fixture>) => {
  const started = await f.service.start(
    { folder: '/work', harness: 'claude-code', login: 'work', by: 'owner' },
    PERSON_ORIGIN,
  );
  if (!started.ok) throw new Error('fixture must start');
  return started.value;
};

describe('the account ids of the login a ferret launches on', () => {
  test('a start reads none, and its spec carries none', async () => {
    let asked = 0;
    const f = fixture(async () => {
      asked += 1;
      return ACCOUNT;
    });
    await begin(f);
    expect(asked).toBe(0);
    expect(f.harness.launched[0]?.account).toBeUndefined();
  });

  test('a resume on a login reads them and hands the harness exactly the two ids', async () => {
    const asked: string[][] = [];
    const f = fixture(async (login, harness) => {
      asked.push([login, harness]);
      return ACCOUNT;
    });
    const id = await begin(f);
    const resumed = await f.service.resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    expect(resumed.ok).toBe(true);
    expect(asked).toEqual([['work', 'claude-code']]);
    expect(f.harness.launched.at(-1)?.account).toEqual(ACCOUNT);
  });

  test('ids that cannot be read leave the spec without them, and a port that throws does not stop the launch', async () => {
    for (const port of [async () => undefined, async () => Promise.reject(new Error('unreadable'))]) {
      const f = fixture(port);
      const id = await begin(f);
      const resumed = await f.service.resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
      expect(resumed.ok).toBe(true);
      expect(f.harness.launched.at(-1)?.account).toBeUndefined();
    }
  });

  test('the conversation a resume names (a copy under a new id) is the one the next restart resumes', async () => {
    const f = fixture(async () => ACCOUNT, new CopyingHarness('claude-code'));
    const id = await begin(f);
    await f.service.resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    await f.service.resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true });
    expect(f.harness.resumed.at(-1)).toBe('copy-1');
  });

  test('a build with no such port launches as before', async () => {
    const f = fixture();
    const id = await begin(f);
    expect((await f.service.resume(id, undefined, { origin: PERSON_ORIGIN, replaceLiveTerminal: true })).ok).toBe(true);
    expect(f.harness.launched.at(-1)?.account).toBeUndefined();
  });
});
