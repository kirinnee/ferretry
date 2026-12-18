import { expect, test } from 'bun:test';
import type { KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { antigravityHomes } from '../../daemon/lib/home.ts';

const TOKEN = 'antigravity-oauth-token-unified';
const TOKEN_PATH = `home/.gemini/antigravity-cli/${TOKEN}`;
const ONBOARDING_PATH = 'home/.gemini/antigravity-cli/cache/onboarding.json';

async function fixture(onboarding = false, noDescriptorReach = false) {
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
  const host = await testHost({
    plugins: [half('logins'), half('antigravity')],
    hostAntigravityHome: '/harness-home',
    ...(noDescriptorReach ? { noDescriptorReach: true as const } : {}),
  });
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

test('an existing marker link is refused rather than overwritten', async () => {
  const f = await fixture();
  try {
    f.host.putRootLink('agent-homes', `${f.spec.ferret}/home/.gemini/antigravity-unified-session`);
    await expect(f.homes.prepareHome({ ...f.spec, ...(await f.mint()) })).rejects.toThrow();
    expect((await f.home.lstat(at(f.home, 'home/.gemini/antigravity-unified-session')))?.kind).toBe('symlink');
  } finally {
    await f.host.stop();
  }
});

test('a host without descriptor reach refuses launch with an unsupported-host sentence', async () => {
  const f = await fixture(false, true);
  try {
    const attempt = f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
    await expect(attempt).rejects.toBeInstanceOf(LaunchRefusal);
    await expect(attempt).rejects.toThrow('this host is unsupported');
  } finally {
    await f.host.stop();
  }
});

test('absent onboarding refuses a stale private onboarding link on revive', async () => {
  const f = await fixture(true);
  try {
    await f.homes.prepareHome({ ...f.spec, ...(await f.mint()) });
    const { credential } = await f.mint();
    await expect(f.homes.prepareHome({ ...f.spec, credential })).rejects.toThrow('onboarding');
    expect((await f.home.lstat(at(f.home, ONBOARDING_PATH)))?.kind).toBe('symlink');
  } finally {
    await f.host.stop();
  }
});

test('the security docs disclose the live host-path limit beside same-user access', async () => {
  for (const doc of ['secrets.md', 'security.md']) {
    const text = await Bun.file(new URL(`../../../../../docs/${doc}`, import.meta.url)).text();
    const disclosure = text
      .split('\n\n')
      .map(paragraph => paragraph.replace(/\s+/gu, ' '))
      .find(paragraph => paragraph.includes('later host-side symlink'));
    expect(disclosure).toBeDefined();
    expect(disclosure).toMatch(/owner|same.user/u);
    expect(disclosure).toMatch(/only at placement/u);
    expect(disclosure).toMatch(/running child/u);
  }
});
