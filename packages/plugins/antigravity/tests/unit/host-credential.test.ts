import { expect, test } from 'bun:test';
import type { KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { antigravityHomes } from '../../daemon/lib/home.ts';

const TOKEN = 'antigravity-oauth-token-unified';
const TOKEN_PATH = `home/.gemini/antigravity-cli/${TOKEN}`;
const ONBOARDING_PATH = 'home/.gemini/antigravity-cli/cache/onboarding.json';

async function fixture(onboarding = false) {
  const roots = new Map<string, KernelPorts['roots']>();
  const half = (id: 'logins' | 'antigravity') =>
    implementDaemon(
      definePlugin({
        id,
        title: id,
        version: '5.0.0',
        api: 5,
        core: false,
        kinds: [],
        permissions:
          id === 'logins'
            ? { roots: ['credentials'], shareCredentials: [TOKEN, 'onboarding.json'] }
            : { roots: ['agent-homes'] },
      }),
      {
        build: ctx => {
          roots.set(id, ctx.kernel.roots);
          return {};
        },
      },
    );
  const host = await testHost({ plugins: [half('logins'), half('antigravity')], hostAntigravityHome: '/harness-home' });
  host.putRoot('harness-home', TOKEN, 'fake credential');
  if (onboarding) host.putRoot('harness-home', 'cache/onboarding.json', '{"onboardingComplete":false}');
  const minter = roots.get('logins');
  const receiver = roots.get('antigravity');
  if (minter === undefined || receiver === undefined) throw new Error('credential fixture was not built');
  const homes = antigravityHomes({ roots: receiver });
  const { login: _login, ...base } = sampleLaunchSpec('antigravity');
  const spec = { ...base, home: await homes.homeFor(base.ferret) };
  const mint = async () => ({
    credential: await minter.shareCredential({ host: 'antigravity', file: TOKEN, receiver: 'antigravity' }),
    ...(onboarding
      ? {
          credentialFiles: {
            'onboarding.json': await minter.shareCredential({
              host: 'antigravity',
              file: 'onboarding.json',
              receiver: 'antigravity',
            }),
          },
        }
      : {}),
  });
  const home = receiver.root('agent-homes', { subfolder: spec.ferret });
  return { host, homes, spec, mint, home };
}

const at = (home: RootHandle, path: string) => {
  const found = home.resolve(path);
  if (!found.ok) throw new Error(found.error);
  return found.value;
};

test('prepare and revive link the host token in place and write only an empty unified marker', async () => {
  const f = await fixture();
  try {
    await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
    expect((await f.home.lstat(at(f.home, TOKEN_PATH)))?.kind).toBe('symlink');
    expect(f.host.rootText('agent-homes', `${f.spec.ferret}/home/.gemini/antigravity-unified-session`)).toBe('');
    expect(await f.homes.hasToken(f.spec.ferret)).toBe(true);
    expect(await f.home.lstat(at(f.home, ONBOARDING_PATH))).toBeUndefined();
    await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
    expect((await f.home.lstat(at(f.home, TOKEN_PATH)))?.kind).toBe('symlink');
    await expect(f.home.readText(at(f.home, TOKEN_PATH))).rejects.toThrow('link_escape');
  } finally {
    await f.host.stop();
  }
});

test('existing host onboarding is linked without inventing or copying consent', async () => {
  const f = await fixture(true);
  try {
    await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
    expect((await f.home.lstat(at(f.home, ONBOARDING_PATH)))?.kind).toBe('symlink');
    await expect(f.home.readText(at(f.home, ONBOARDING_PATH))).rejects.toThrow('link_escape');
  } finally {
    await f.host.stop();
  }
});

test('a forged capability cannot place a credential or fabricate the unified marker', async () => {
  const f = await fixture();
  try {
    await expect(f.homes.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow();
    expect(await f.home.lstat(at(f.home, TOKEN_PATH))).toBeUndefined();
    expect(f.host.rootText('agent-homes', `${f.spec.ferret}/home/.gemini/antigravity-unified-session`)).toBeUndefined();
  } finally {
    await f.host.stop();
  }
});
