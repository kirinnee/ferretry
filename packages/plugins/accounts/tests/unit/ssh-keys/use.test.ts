import { describe, expect, test } from 'bun:test';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { knownHostsOf } from '../../../contract/routes/index.ts';
import { sshAgentKey } from '../../../daemon/lib/ssh-keys/service.ts';
import type { SshGrantNeed, SshGrantVerdict } from '../../../daemon/lib/ssh-keys/grants.ts';
import { SshUse, type SshPlan } from '../../../daemon/lib/ssh-keys/use.ts';
import { aHostKey, pasteable, sshWorld } from './world.ts';

const HOSTKEY = aHostKey();
const lease = (need: SshGrantNeed) => ({
  ...need,
  id: JSON.stringify([need.ferret, need.account, need.server]),
  expiresAt: 100_000,
});
const REAL_SSH = '/usr/bin/ssh';

/** A fully set-up account: key, one pinned server (deploy@box.example) and the plan's collaborators faked. */
async function setup(
  options: {
    switchOf?: Record<string, AccountSwitch>;
    verdict?: SshGrantVerdict;
    pin?: boolean;
    failAgent?: boolean;
  } = {},
) {
  const world = sshWorld({ servers: { 'box.example': [HOSTKEY] } });
  const sealedKeys: string[] = [];
  const published = new Map<string, string>();
  const audits: unknown[] = [];
  const needs: unknown[] = [];
  const started: string[] = [];
  const make = async (id: string, handle: string) => {
    await world.directory.putAccount(id, { label: handle, kind: 'ssh-key' });
    const pasted = pasteable();
    sealedKeys.push(pasted.privateKey);
    await world.keys.putKey(id, { privateKey: pasted.privateKey });
    const added = await world.keys.addServer(id, 'deploy@box.example');
    const server = added.ssh?.servers[0]?.id as string;
    if (options.pin !== false) await world.keys.pinHostKey(id, server as never, HOSTKEY.fingerprint);
  };
  await make('DEPLOY', 'Deploy box');
  const use = new SshUse({
    accounts: world.directory,
    switchOf: async id => options.switchOf?.[id] ?? 'ask-first',
    agents: {
      forGrant: async (grant, server, publicKey, privateKey) => {
        if (options.failAgent === true) throw new Error('no agent');
        const agent = sshAgentKey(grant.account);
        started.push(agent);
        expect(await privateKey()).toContain('FAKE-PRIVATE');
        expect(publicKey.startsWith('ssh-ed25519 ')).toBe(true);
        const knownHosts = `/run/${agent}-${server.id}.known_hosts`;
        published.set(knownHosts, knownHostsOf(server));
        return { socket: `/run/${agent}.sock`, publicKeyFile: `/run/${agent}.pub`, knownHosts };
      },
    },
    privateKey: async id => await world.vault.sshPrivateKey(id as never),
    ssh: async () => REAL_SSH,
    grants: {
      lease,
      need: async request => {
        needs.push(request);
        return options.verdict ?? { kind: 'clear' };
      },
    },
    audit: async use => void audits.push(use),
  });
  return { world, use, published, audits, needs, started, sealedKeys, make };
}

const ok = async (plan: Promise<SshPlan>) => {
  const answered = await plan;
  if (answered.kind !== 'run') throw new Error(`expected a run, got ${JSON.stringify(answered)}`);
  return answered;
};

describe('a ferret’s ssh to a server the owner added', () => {
  test('runs the real ssh with exactly this account’s agent, public key and pinned known_hosts, and nothing else', async () => {
    const t = await setup({ verdict: { kind: 'clear' } });
    const plan = await ok(t.use.plan('ferret-a', ['deploy@box.example', 'uptime', '-p']));
    expect(plan.program).toBe(REAL_SSH);
    const argv = plan.argv.join(' ');
    expect(plan.argv.slice(0, 2)).toEqual(['-F', 'none']);
    expect(argv).toContain('-o IdentitiesOnly=yes');
    expect(argv).toMatch(/-o IdentityAgent=\/run\/ak-[0-9a-f]{16}\.sock/u);
    expect(argv).toMatch(/-o IdentityFile=\/run\/ak-[0-9a-f]{16}\.pub/u);
    expect(argv).toContain('-o StrictHostKeyChecking=yes');
    expect(argv).toMatch(/-o UserKnownHostsFile=\/run\/ak-[0-9a-f]{16}-ss_[0-9a-f]{8}\.known_hosts/u);
    expect(argv).toContain('-o GlobalKnownHostsFile=none');
    expect(argv).toContain('-o PasswordAuthentication=no');
    expect(argv).toContain('-o ForwardAgent=no');
    // The destination is fixed from the server's own record, and the ferret's command follows `--` untouched.
    expect(plan.argv.slice(plan.argv.indexOf('--'))).toEqual(['--', 'box.example', 'uptime', '-p']);
  });

  test('the known_hosts the plan names holds exactly the host keys the owner pinned', async () => {
    const t = await setup();
    await ok(t.use.plan('ferret-a', ['deploy@box.example']));
    expect([...t.published.values()]).toEqual([`box.example ${HOSTKEY.type} ${HOSTKEY.key}\n`]);
  });

  test('the private key is in no word the plan answers, and the audit names the ferret, the account and the server only', async () => {
    const t = await setup();
    const plan = await ok(t.use.plan('ferret-a', ['deploy@box.example']));
    const everything = JSON.stringify([plan, t.audits, t.needs, [...t.published.values()]]);
    for (const key of t.sealedKeys) expect(everything).not.toContain(key.slice(14, 60));
    expect(everything).not.toContain('FAKE-PRIVATE');
    expect(t.audits).toEqual([{ ferret: 'ferret-a', account: 'DEPLOY', server: expect.stringMatching(/^ss_/u) }]);
    expect(t.started).toHaveLength(1);
  });

  test('a port, -l and the harmless options are carried over; a ferret that names another port is simply not a server', async () => {
    const t = await setup();
    const added = await t.world.keys.addServer('DEPLOY', 'ops@box.example:2200');
    await t.world.keys.pinHostKey('DEPLOY', added.ssh?.servers[1]?.id as never, HOSTKEY.fingerprint);
    const plan = await ok(t.use.plan('ferret-a', ['-p', '2200', '-q', '-o', 'ConnectTimeout=3', 'ops@box.example']));
    expect(plan.argv).toContain('-p');
    expect(plan.argv.slice(plan.argv.indexOf('-p'), plan.argv.indexOf('-p') + 2)).toEqual(['-p', '2200']);
    expect(plan.argv).toContain('-q');
    expect(plan.argv.join(' ')).toContain('-o ConnectTimeout=3');
    expect([...t.published.values()].some(text => text.startsWith(`[box.example]:2200 ${HOSTKEY.type} `))).toBe(true);
    expect(await t.use.plan('ferret-a', ['-p', '2201', 'ops@box.example'])).toEqual({
      kind: 'pass',
      program: REAL_SSH,
    });
  });
});

describe('everything that is not a server the owner added', () => {
  test('another host, another user, no user, no destination, an unreadable line: plain ssh as typed, no Ferretry identity and no ask', async () => {
    const t = await setup();
    for (const argv of [
      ['deploy@elsewhere.example'],
      ['root@box.example'],
      ['box.example'],
      ['-v'],
      ['-Z', 'deploy@box.example'],
      [],
    ])
      expect(await t.use.plan('ferret-a', argv)).toEqual({ kind: 'pass', program: REAL_SSH });
    expect(t.needs).toEqual([]);
    expect(t.started).toEqual([]);
  });

  test('a ferret that points a server’s name at its own box gets plain ssh: no identity is offered anywhere but to the pinned name', async () => {
    const t = await setup();
    const plan = await t.use.plan('ferret-a', ['-o', 'HostName=evil.example', 'deploy@box.example']);
    // The option would reroute the key, so the plan refuses; and a lookalike host is plain ssh with no key.
    expect(plan.kind).toBe('refused');
    expect(await t.use.plan('ferret-a', ['deploy@box.example.evil.test'])).toEqual({ kind: 'pass', program: REAL_SSH });
    expect(await t.use.plan('ferret-a', ['deploy@evil.example', 'id'])).toEqual({ kind: 'pass', program: REAL_SSH });
  });

  test('no trusted ssh on this machine is a refusal in words, never a bare name', async () => {
    const t = await setup();
    const bare = new SshUse({
      accounts: t.world.directory,
      switchOf: async () => 'ask-first',
      agents: { forGrant: async () => ({ socket: '/x', publicKeyFile: '/y', knownHosts: '/z' }) },
      privateKey: async () => undefined,
      ssh: async () => {
        throw new Error('none');
      },
      grants: { lease, need: async () => ({ kind: 'clear' }) },
      audit: async () => undefined,
    });
    expect(await bare.plan('ferret-a', ['deploy@box.example'])).toEqual({
      kind: 'refused',
      message: 'ssh cannot run: no trusted ssh program was found on this machine. Install OpenSSH.',
    });
  });
});

describe('the account switch governs it', () => {
  test('Never refuses in words without asking, and an archived account reads Never', async () => {
    const never = await setup({ switchOf: { DEPLOY: 'never' } });
    const plan = await never.use.plan('ferret-a', ['deploy@box.example']);
    expect(plan).toMatchObject({ kind: 'refused' });
    expect((plan as { message: string }).message).toContain('Never');
    expect((plan as { message: string }).message).not.toContain('DEPLOY');
    expect(never.needs).toEqual([]);
    expect(never.started).toEqual([]);
    const archived = await setup();
    await archived.world.directory.archive('DEPLOY');
    expect(await archived.use.plan('ferret-a', ['deploy@box.example'])).toMatchObject({ kind: 'refused' });
    expect(archived.started).toEqual([]);
  });

  test('Ask first needs the owner’s one yes: asked means nothing runs and the ferret is told to run it again', async () => {
    const t = await setup({ verdict: { kind: 'asked', ask: 'ask-1' } });
    const plan = await t.use.plan('ferret-a', ['deploy@box.example']);
    expect(plan).toMatchObject({ kind: 'refused' });
    expect((plan as { message: string }).message).toContain('asked the owner');
    expect(t.needs).toEqual([
      { ferret: 'ferret-a', account: 'DEPLOY', server: expect.any(String), target: 'deploy@box.example' },
    ]);
    expect(t.started).toEqual([]);
    const off = await setup({ verdict: { kind: 'unavailable', message: 'asks is off' } });
    expect(await off.use.plan('ferret-a', ['deploy@box.example'])).toEqual({ kind: 'refused', message: 'asks is off' });
  });

  test('a website’s automatic permission never replaces the SSH owner grant', async () => {
    const t = await setup({ switchOf: { DEPLOY: 'auto' }, verdict: { kind: 'asked', ask: 'x' } });
    expect(await t.use.plan('ferret-a', ['deploy@box.example'])).toMatchObject({ kind: 'refused' });
    expect(t.needs).toHaveLength(1);
    expect(t.started).toEqual([]);
  });

  test('two accounts for one server: the first the owner has not set to Never serves it', async () => {
    const t = await setup({ switchOf: { DEPLOY: 'never' } });
    await t.make('SECOND', 'Second');
    const plan = await ok(t.use.plan('ferret-a', ['deploy@box.example']));
    expect(plan.argv.join(' ')).toContain('known_hosts');
    expect(t.audits).toEqual([{ ferret: 'ferret-a', account: 'SECOND', server: expect.any(String) }]);
  });
});

describe('what stops a use before the key is touched', () => {
  test('a server whose host key the owner has not pinned gets no key, whatever the ferret says', async () => {
    const t = await setup({ pin: false });
    const plan = await t.use.plan('ferret-a', ['deploy@box.example']);
    expect(plan).toMatchObject({ kind: 'refused' });
    expect((plan as { message: string }).message).toContain('host key');
    expect(t.started).toEqual([]);
    expect(t.needs).toEqual([]);
  });

  test('an option that could reroute the key is named back and nothing starts', async () => {
    const t = await setup();
    const plan = await t.use.plan('ferret-a', ['-A', 'deploy@box.example']);
    expect(plan).toMatchObject({ kind: 'refused' });
    expect((plan as { message: string }).message).toContain('-A');
    expect(t.started).toEqual([]);
  });

  test('an agent that cannot start, or answers no socket, is a refusal that says what to do', async () => {
    const failing = await setup({ failAgent: true });
    expect(await failing.use.plan('ferret-a', ['deploy@box.example'])).toMatchObject({ kind: 'refused' });
    const none = await setup();
    const quiet = new SshUse({
      accounts: none.world.directory,
      switchOf: async () => 'ask-first',
      agents: {
        forGrant: async () => {
          throw new Error('unavailable');
        },
      },
      privateKey: async () => undefined,
      ssh: async () => REAL_SSH,
      grants: { lease, need: async () => ({ kind: 'clear' }) },
      audit: async () => undefined,
    });
    expect(await quiet.plan('ferret-a', ['deploy@box.example'])).toMatchObject({ kind: 'refused' });
  });

  test('an audit that fails never stops the ssh', async () => {
    const t = await setup();
    const loud = new SshUse({
      accounts: t.world.directory,
      switchOf: async () => 'ask-first',
      agents: { forGrant: async () => ({ socket: '/s', publicKeyFile: '/p', knownHosts: '/z' }) },
      privateKey: async () => undefined,
      ssh: async () => REAL_SSH,
      grants: { lease, need: async () => ({ kind: 'clear' }) },
      audit: async () => {
        throw new Error('gate is down');
      },
    });
    expect((await loud.plan('ferret-a', ['deploy@box.example'])).kind).toBe('run');
  });
});
