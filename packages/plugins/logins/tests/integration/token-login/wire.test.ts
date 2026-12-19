/**
 * The Claude 1-year token login through the real Logins daemon (`tokenLoginRoutes` wired in `buildLoginsDaemon`): the
 * `POST /v1/logins/:loginId/token/start` and `.../token/code` routes over a real `script` pty around a `claude` stand-in,
 * the kernel's real roots port for the throwaway config folder, and the kernel's config writer. Only the Vault is a
 * stand-in (it records what it is handed), so the one thing the token may reach is seen to be the Vault call.
 */
import { FakeGate } from '@ferretry/core-gate/contract/testing';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, owner, standInAdmission, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { buildLoginsDaemon } from '../../../daemon/index.ts';
import { inProcessHousekeeping } from '../../support/housekeeping.ts';
import { waitFor } from '../../support/real-ports.ts';
import { emptyVault } from '../../support/fake-vault.ts';
import {
  SETUP_TOKEN,
  hasLinuxScript,
  startRealChild,
  writeFakeSetupTokenClaude,
} from '../../support/setup-token-child.ts';

// The kernel's stand-in supplies caller identity only. The owner on the host is who asks, and Gate's judge lets the
// owner's own write (here a login file that names a secret) into effect.
const gate = { ...standInAdmission(() => owner()), judgeConfigWrite: () => 'apply' as const };

let home: string;
let bin: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-token-wire-'));
  bin = join(home, 'bin');
  await mkdir(bin);
  await mkdir(join(home, 'state', 'logins', 'credentials'), { recursive: true, mode: 0o700 });
  await writeFakeSetupTokenClaude(bin);
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const roots = () =>
  rootsPortFor(
    nodeFs(() => 'fixture'),
    { home, plugin: 'logins', worktrees: `${home}-worktrees` },
    ['credentials'],
    () => undefined,
  );

/** The default composition over the real roots; `outcome`, when given, is what the config writer answers a login write. */
function composed(outcome?: ConfigWriteOutcome) {
  const daemon = buildLoginsDaemon();
  const real = roots();
  return implementDaemon(daemon.manifest, {
    build: context => {
      if (daemon.build === undefined) throw new Error('missing build');
      const workers = inProcessHousekeeping({ root: real.root('credentials'), fetch: context.kernel.fetch }, []);
      const config =
        outcome === undefined
          ? context.kernel.config
          : { ...context.kernel.config, writeAsCaller: async () => outcome, etag: async () => 'etag' };
      return daemon.build({ ...context, kernel: { ...context.kernel, roots: real, workers, config } });
    },
  });
}

async function machine(options: { readonly outcome?: ConfigWriteOutcome; readonly logins?: unknown } = {}) {
  const puts: { readonly name: string; readonly value: string }[] = [];
  const vault = {
    ...emptyVault(),
    put: async (name: string, value: string) => {
      puts.push({ name, value });
    },
  };
  const host = await testHost({
    plugins: [composed(options.outcome)],
    gate,
    fakes: { gate: new FakeGate(), vault },
    config: { logins: options.logins ?? {} },
    clock: fixedClock(instantFromEpochMs(Date.parse('2026-12-09T09:00:00Z'))),
    start: startRealChild(bin),
  });
  return { host, puts };
}

const leftovers = async () =>
  (await readdir(join(home, 'state', 'logins', 'credentials'))).filter(name => name.startsWith('.setup-token-'));

describe.skipIf(!hasLinuxScript)('the token login routes, with a real pty', () => {
  it('should hand back the link, take the code, put the token only in the Vault and write the login', async () => {
    const { host, puts } = await machine();
    try {
      const started = await host.request('POST', '/v1/logins/work/token/start', { body: {} });
      expect(started.status).toBe(200);
      expect(
        String((started.json() as { url?: unknown }).url).startsWith('https://claude.com/cai/oauth/authorize?'),
      ).toBe(true);
      expect(await leftovers()).toHaveLength(1);

      const sent = await host.request('POST', '/v1/logins/work/token/code', { body: { code: 'the-code' } });
      expect(sent.status).toBe(200);
      expect(sent.json()).toEqual({ ok: true });
      expect(puts).toEqual([{ name: 'CLAUDE_TOKEN_WORK', value: SETUP_TOKEN }]);
      // Everything the daemon said or logged names the secret, never the value, the code or the link's state.
      const wire = JSON.stringify({ sent: sent.json(), logs: host.logs, events: host.published });
      expect(wire.includes(SETUP_TOKEN)).toBe(false);
      expect(wire.includes('the-code')).toBe(false);
      expect(wire).toContain('token login stored');
    } finally {
      await host.stop();
    }
    // The flow ended with the token, and the child with it: the folder it was given goes once the child has exited.
    await waitFor(async () => (await leftovers()).length === 0, 'the config folder to be removed');
  });

  it('should let a token login that already exists be signed in again, and refuse one that is not a Claude token login', async () => {
    const { host } = await machine({
      logins: {
        again: {
          harness: 'claude-code',
          store: 'environment',
          provider: 'anthropic',
          token: '${secret:CLAUDE_TOKEN_AGAIN}',
        },
        usual: { harness: 'claude-code', store: 'ferretry' },
      },
    });
    try {
      const refused = await host.request('POST', '/v1/logins/usual/token/start', { body: {} });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.json())).toContain('token_login_login_exists');
      const again = await host.request('POST', '/v1/logins/again/token/start', { body: {} });
      expect(again.status).toBe(200);
    } finally {
      await host.stop();
    }
  });

  for (const [name, outcome, sentence] of [
    ['held for the owner', { kind: 'held', etag: 'e', id: 'h', sentences: [] }, 'waiting for the owner to approve'],
    ['a conflict', { kind: 'conflict' }, 'could not be written'],
    ['refused', { kind: 'refused', reason: 'schema', issues: [] }, 'could not be written'],
  ] as const) {
    it(`should say so when the login file write is ${name}, with the token already safe in the Vault`, async () => {
      const { host, puts } = await machine({ outcome });
      try {
        const started = await host.request('POST', '/v1/logins/work/token/start', { body: {} });
        expect(started.status).toBe(200);
        const sent = await host.request('POST', '/v1/logins/work/token/code', { body: { code: 'the-code' } });
        const answer = sent.json() as { ok?: unknown; reason?: unknown };
        expect(answer.ok).toBe(false);
        expect(String(answer.reason)).toContain(sentence);
        expect(puts).toEqual([{ name: 'CLAUDE_TOKEN_WORK', value: SETUP_TOKEN }]);
      } finally {
        await host.stop();
      }
    });
  }
});
