/** REAL git, ssh-keygen and ssh-agent read the settings file of a ferret while it "runs": one environment, and only the file changes. */
import { afterAll, describe, expect, test } from 'bun:test';
import { shippedHarnessFacts } from '../../support/harness-facts.ts';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FerretGit, FerretSettings, ferretSettingsName } from '../../../daemon/features/launch/ferret-settings.ts';
import { accountLaunchParts } from '../../../daemon/features/launch/parts.ts';
import { REFUSE_TO_SIGN_TEXT, signingProgramText } from '../../../daemon/features/launch/signing-programs.ts';
import { gitSettingsText } from '../../../daemon/lib/git-settings-text.ts';

const base = mkdtempSync(join(tmpdir(), 'fs-'));
const agents: number[] = [];
afterAll(() => {
  // Only the agents this file started, each by its own number.
  for (const pid of agents) process.kill(pid);
  rmSync(base, { recursive: true, force: true });
});
const PATH = process.env['PATH'] ?? '';
const run = (program: string, argv: readonly string[], env: Record<string, string> = {}, cwd = base) => {
  const done = spawnSync(program, [...argv], {
    cwd,
    encoding: 'utf8',
    env: { PATH, HOME: join(base, 'home'), ...env },
  });
  return { code: done.status, out: done.stdout.trim(), err: done.stderr.trim() };
};
mkdirSync(join(base, 'home'));
const gh = join(base, 'gh');
mkdirSync(gh, { mode: 0o700 });
const program = (name: string, text: string): string => {
  writeFileSync(join(gh, name), text);
  chmodSync(join(gh, name), 0o700);
  return join(gh, name);
};
const refuseToSign = program('refuse', REFUSE_TO_SIGN_TEXT);
const sshHelper = program('helper', "#!/bin/sh\necho 'Refused: no Git account' >&2\nexit 1\n");

/** An account with a key in an agent of its own; the program Git signs with names that agent. */
function person(name: string): { readonly git: FerretGit; readonly publicKey: string } {
  const key = join(base, name);
  run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', key]);
  const socket = `${key}.sock`;
  const started = run('ssh-agent', ['-a', socket]);
  agents.push(Number(/SSH_AGENT_PID=(\d+)/u.exec(started.out)?.[1]));
  run('ssh-add', ['-q', key], { SSH_AUTH_SOCK: socket });
  rmSync(key);
  return {
    publicKey: readFileSync(`${key}.pub`, 'utf8').trim(),
    git: {
      kind: 'account',
      ssh: true,
      settings: [
        ['user.name', name],
        ['user.email', `${name}@example.com`],
        ['gpg.format', 'ssh'],
        ['user.signingkey', `${key}.pub`],
        ['commit.gpgsign', 'true'],
        ['gpg.ssh.program', program(`${name}-sign`, signingProgramText(socket))],
        ['core.sshCommand', sshHelper],
      ],
    },
  };
}
const ann = person('ann');
const bob = person('bob');
writeFileSync(join(base, 'allowed'), `ann@example.com ${ann.publicKey}\nbob@example.com ${bob.publicKey}\n`);

const settings = new FerretSettings({
  folder: {
    path: gh,
    isPrivate: async () => true,
    read: async name => (existsSync(join(gh, name)) ? readFileSync(join(gh, name), 'utf8') : undefined),
    publish: async (name, text, mode) => {
      writeFileSync(join(gh, `.${name}`), text, { mode });
      renameSync(join(gh, `.${name}`), join(gh, name));
    },
  },
  tools: async () => ({ sshHelper, refuseToSign }),
  person: async () => ({ rules: [], transports: new Map() }),
  log: { warn: message => void expect(message).toBe('no warning') },
});

let made = 0;
/** A ferret's own repository, with the person's own name in it, and its environment for life. */
async function ferret(git: FerretGit, own = '', where: 'outside' | 'sandbox' = 'outside') {
  made += 1;
  const id = `f${String(made)}`;
  const work = join(base, id);
  mkdirSync(work);
  run('git', ['init', '-q'], {}, work);
  run('git', ['config', 'user.name', 'person'], {}, work);
  run('git', ['config', 'user.email', 'person@example.com'], {}, work);
  const started = (await settings.start(id, git))?.env;
  // A launch appends our words to the ones a login brings.
  const env = {
    ...started,
    GIT_CONFIG_PARAMETERS: `${own} ${started?.['GIT_CONFIG_PARAMETERS'] ?? ''}`.trim(),
    // Claude's sandbox puts its own words in the place of ours, for its proxy, and keeps the numbered settings.
    ...(where === 'sandbox' ? { GIT_CONFIG_PARAMETERS: "'http.proxyAuthMethod=basic'" } : {}),
  };
  const git_ = (...argv: string[]) => run('git', argv, env, work);
  return {
    id,
    git: git_,
    commit: (...more: string[]) => {
      const done = git_('commit', '-q', '--allow-empty', '-m', 'x', ...more);
      if (done.code !== 0) return done.err;
      return run(
        'git',
        ['-c', `gpg.ssh.allowedSignersFile=${join(base, 'allowed')}`, 'log', '-1', '--format=%an <%ae> %G? %GS'],
        {},
        work,
      ).out;
    },
    push: () => git_('push', 'https://github.com/o/r.git', 'HEAD:refs/heads/x').err,
  };
}

describe('one environment for life, and only the file changes', () => {
  test('started without an account Git is the person’s; an account that comes signs at once; the next one leaves nothing of it', async () => {
    const f = await ferret({ kind: 'none' });
    expect(f.commit()).toBe('person <person@example.com> N');
    for (const other of [{ kind: 'none' }, { kind: 'no-identity' }, { kind: 'closed', file: '/x' }] as FerretGit[]) {
      const before = f.git('config', '--list').out;
      await settings.renew(f.id, other);
      expect(f.git('config', '--list').out).toBe(before);
    }
    await settings.renew(f.id, ann.git);
    expect(f.commit()).toBe('ann <ann@example.com> G ann@example.com');
    await settings.renew(f.id, bob.git);
    expect(f.commit()).toBe('bob <bob@example.com> G bob@example.com');
  });
  test('taken away: the last name, unsigned; -S is refused in a sentence and takes no key of the person; a push is refused by the helper', async () => {
    const f = await ferret(ann.git);
    f.commit();
    await settings.renew(f.id, { kind: 'none' });
    expect(f.commit()).toBe('ann <ann@example.com> N');
    expect(f.commit('-S')).toContain('Ferretry: this ferret has no Git account here');
    expect(f.push()).toContain('Refused: no Git account');
    await settings.start(f.id, { kind: 'none' });
    expect(f.push()).toContain('Refused: no Git account');
  });
  test('above linked repositories and the links go: Git answers as for a new ferret there, at once and after a restart', async () => {
    writeFileSync(join(gh, 'closed'), gitSettingsText([['protocol.https.allow', 'never']]));
    const f = await ferret({ kind: 'closed', file: join(gh, 'closed') });
    expect(f.push()).toContain("transport 'https' not allowed");
    await settings.renew(f.id, { kind: 'none' });
    const fresh = await ferret({ kind: 'none' });
    // The first -S makes gpg create its own folder, and says so.
    const words = (one: typeof f) =>
      (one.commit() + one.commit('-S') + one.push()).replaceAll(one.id, '').replace(/^gpg: .* created\n/gmu, '');
    const asNew = words(fresh);
    expect(words(f)).toBe(asNew);
    expect(asNew).toContain('person <person@example.com> N');
    expect(asNew).not.toContain('not allowed');
    expect((await settings.start(f.id, { kind: 'none' }))?.env['GIT_CONFIG_PARAMETERS']).toBe(
      `'include.path=${join(gh, ferretSettingsName(f.id))}'`,
    );
  });
  test('words of a login in the newer spelling before ours: Git reads both, and ours last', async () => {
    const f = await ferret(ann.git, `'user.name'='login' 'http.proxy'='http://login.example:1'`);
    expect(f.git('config', 'http.proxy').out).toBe('http://login.example:1');
    expect(f.git('config', 'user.name').out).toBe('ann');
  });
  test('the file gone under a ferret that had an account: no push at all, never the person’s', async () => {
    const f = await ferret(ann.git);
    f.commit();
    rmSync(join(gh, ferretSettingsName(f.id)));
    expect(f.push()).toContain("transport 'https' not allowed");
    expect(f.commit()).toContain('empty ident name');
  });
  test('in a sandbox that puts its own GIT_CONFIG_PARAMETERS in the place of ours: the account comes, goes and comes back all the same', async () => {
    const f = await ferret({ kind: 'none' }, '', 'sandbox');
    expect(f.commit()).toBe('person <person@example.com> N');
    await settings.renew(f.id, ann.git);
    expect(f.commit()).toBe('ann <ann@example.com> G ann@example.com');
    await settings.renew(f.id, { kind: 'none' });
    expect(f.commit()).toBe('ann <ann@example.com> N');
    await settings.renew(f.id, bob.git);
    expect(f.commit()).toBe('bob <bob@example.com> G bob@example.com');
    const started = await ferret(ann.git, '', 'sandbox');
    expect(started.commit()).toBe('ann <ann@example.com> G ann@example.com');
    // A file nobody can read there: no commit and no push, never the person's.
    rmSync(join(gh, ferretSettingsName(started.id)));
    expect(started.commit()).toContain('empty ident name');
    expect(started.push()).toContain("transport 'https' not allowed");
    writeFileSync(join(gh, 'closed'), gitSettingsText([['protocol.https.allow', 'never']]));
    expect((await ferret({ kind: 'closed', file: join(gh, 'closed') }, '', 'sandbox')).push()).toContain(
      "transport 'https' not allowed",
    );
  });
  test('had an account, above linked repositories now: the last name stays, there and when the links go', async () => {
    const f = await ferret(ann.git);
    await settings.renew(f.id, { kind: 'closed', file: join(gh, 'closed') });
    expect(f.commit()).toBe('ann <ann@example.com> N');
    await settings.renew(f.id, { kind: 'none' });
    expect(f.commit()).toBe('ann <ann@example.com> N');
  });
  test('a shell that takes every variable with KEY in its name away: Git answers for dsh and Codex, where the numbered settings would stop it', async () => {
    const start = async (harness: string) => {
      const parts = await accountLaunchParts({
        settings,
        harnessFacts: shippedHarnessFacts,
        commonDirectory: async () => undefined,
        projects: async () => [],
        accounts: async () => [],
        kit: async () => Promise.reject(new Error('never asked')),
      }).parts({ ferret: `k-${harness}`, folder: base, harness } as never);
      const env = parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0] ?? {};
      return Object.fromEntries(Object.entries(env).filter(([name]) => !name.includes('KEY')));
    };
    const plain = await ferret({ kind: 'none' });
    for (const harness of ['dsh', 'codex']) {
      const env = await start(harness);
      expect(run('git', ['status', '--short'], env, join(base, plain.id)).code).toBe(0);
      await settings.renew(`k-${harness}`, ann.git);
      expect(run('git', ['config', 'user.name'], env, join(base, plain.id)).out).toBe('ann');
    }
    expect(run('git', ['status', '--short'], await start('claude-code'), join(base, plain.id)).err).toContain(
      'missing config key GIT_CONFIG_KEY_0',
    );
  });
  test('both ways at once answer as one of them does', async () => {
    const answers = (one: Awaited<ReturnType<typeof ferret>>) => {
      const held = new Map<string, Set<string>>();
      for (const row of one.git('config', '--list', '-z').out.split('\0').filter(Boolean)) {
        const [key = '', value = ''] = row.split('\n');
        // Git takes the last of a name; the rewrites of an address are a set.
        held.set(key, key.endsWith('.insteadof') ? new Set([...(held.get(key) ?? []), value]) : new Set([value]));
      }
      for (const key of ['http.proxyauthmethod', 'include.path']) held.delete(key);
      return held;
    };
    const given: FerretGit = {
      ...(ann.git as Extract<FerretGit, { kind: 'account' }>),
      settings: [
        ...(ann.git as Extract<FerretGit, { kind: 'account' }>).settings,
        ['url.git@github.com:.insteadOf', 'https://github.com/'],
        ['url.git@github.com:.insteadOf', 'git@nick:'],
      ],
    };
    expect(answers(await ferret(given))).toEqual(answers(await ferret(given, '', 'sandbox')));
  });
  test('a name and a nickname of strangers: Git reads exactly our settings and those words, not one more', async () => {
    const odd = 'Ann "x" \\ # boss; [core] sshCommand = evil';
    const given = [
      ['user.name', `${odd}\n[core]\n\tsshCommand = evil`],
      [`url.ssh://git@github.com/.insteadOf`, `git@we"ird\\host#;:`],
      [`url.ssh://a"]\n[core]/.insteadOf`, 'b'],
    ] as const;
    writeFileSync(join(base, 'odd'), gitSettingsText(given));
    expect(
      run('git', ['config', '--file', join(base, 'odd'), '--list', '-z'])
        .out.split('\0')
        .filter(Boolean),
    ).toEqual([
      `user.name\n${odd} [core]  sshCommand = evil`,
      `url.ssh://git@github.com/.insteadof\ngit@we"ird\\host#;:`,
      `url.ssh://a"] [core]/.insteadof\nb`,
    ]);
  });
});
