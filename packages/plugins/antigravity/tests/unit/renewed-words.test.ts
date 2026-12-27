import { expect, test } from 'bun:test';
import type { KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { antigravityHomes } from '../../daemon/lib/home.ts';

// What a person reads when the kernel would not move a renewed Antigravity file aside: the harness turns a case the kernel names (never a
// path) into a whole sentence. The kernel root here refuses with exactly the cases the real one does; every sentence is compared whole.
const TOKEN = 'antigravity-oauth-token-unified';

async function fixture(refuse: { at: 'sign-in' | 'consent'; error: unknown }) {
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
  });
  host.putRoot('harness-home', TOKEN, 'fake credential');
  host.putRoot('harness-home', 'cache/onboarding.json', '{"onboardingComplete":false}');
  const minter = roots.get('logins');
  const receiver = roots.get('antigravity');
  if (minter === undefined || receiver === undefined) throw new Error('credential fixture was not built');
  // The receiver's roots, with ONE difference: placing the chosen file is refused as the kernel refuses a renewed file it will not move.
  const refusing = new Proxy(receiver, {
    get: (roots, key) => {
      if (key !== 'root') return Reflect.get(roots, key);
      return (...args: Parameters<KernelPorts['roots']['root']>) =>
        new Proxy(roots.root(...args), {
          get: (target, member) => {
            if (member === 'linkCredential')
              return async (credential: unknown, place: string) => {
                const wanted = refuse.at === 'consent' ? place.endsWith('/onboarding.json') : place.endsWith(TOKEN);
                if (wanted) throw refuse.error;
                return (target as RootHandle).linkCredential(credential as never, place as never);
              };
            const value = Reflect.get(target, member);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
    },
  });
  const homes = antigravityHomes({ roots: refusing });
  const { login: _login, ...base } = sampleLaunchSpec('antigravity');
  const spec = { ...base, home: await homes.homeFor(base.ferret) };
  const credential = await minter.shareCredential({ host: 'antigravity', file: TOKEN, receiver: 'antigravity' });
  const onboarding = await minter.shareCredential({
    host: 'antigravity',
    file: 'onboarding.json',
    receiver: 'antigravity',
  });
  const start = () =>
    homes.prepareHome({ ...spec, credential, credentialFiles: { 'onboarding.json': onboarding } }).then(
      () => undefined,
      (error: unknown) => error,
    );
  return { host, start };
}

const refusal = (name: string, detail?: string) => ({ refusal: name, ...(detail === undefined ? {} : { detail }) });
const MAY_RUN = (what: string, who: string) =>
  `Antigravity renewed its ${what} in this ferret's home, and ${who}. Stop it, then start the ferret again. Nothing was changed.`;
const NOT_PLAIN = (what: string) =>
  `Antigravity's ${what} in this ferret's home is not what Ferretry expects, so the ferret was not started. Nothing was changed. Start a new Antigravity ferret; this one's chat stays.`;

const cases: { name: string; at: 'sign-in' | 'consent'; error: unknown; words: string }[] = [
  {
    name: 'the sign-in is not a plain file',
    at: 'sign-in',
    error: refusal('sign_in_not_plain', 'not_plain'),
    words: NOT_PLAIN('sign-in'),
  },
  {
    name: 'the consent record is not a plain file',
    at: 'consent',
    error: refusal('sign_in_not_plain', 'not_plain'),
    words: NOT_PLAIN('consent record'),
  },
  {
    name: 'an agy of this ferret may still run (named by program and number)',
    at: 'sign-in',
    error: refusal('agent_may_run', 'agent_running:agy:123'),
    words: MAY_RUN('sign-in', 'an Antigravity of this ferret (agy, number 123) may still be running'),
  },
  {
    name: 'the same for the consent record',
    at: 'consent',
    error: refusal('agent_may_run', 'agent_running:agy:123'),
    words: MAY_RUN('consent record', 'an Antigravity of this ferret (agy, number 123) may still be running'),
  },
  {
    name: 'it could not be proved that none runs',
    at: 'sign-in',
    error: refusal('agent_may_run', 'not_proved'),
    words: MAY_RUN('sign-in', 'Ferretry could not prove that no Antigravity of this ferret still runs'),
  },
  {
    name: 'a running agent with no detail at all is the same not-proved sentence',
    at: 'sign-in',
    error: refusal('agent_may_run'),
    words: MAY_RUN('sign-in', 'Ferretry could not prove that no Antigravity of this ferret still runs'),
  },
];

for (const one of cases) {
  test(`${one.name}: the whole sentence, as a launch refusal`, async () => {
    const f = await fixture({ at: one.at, error: one.error });
    try {
      const error = await f.start();
      expect(error).toBeInstanceOf(LaunchRefusal);
      expect((error as LaunchRefusal).message).toBe(one.words);
    } finally {
      await f.host.stop();
    }
  });
}

test('any other refusal, and anything that is not a refusal at all, goes through unchanged', async () => {
  for (const error of [refusal('outside'), new Error('plain failure'), 'a string']) {
    const f = await fixture({ at: 'sign-in', error });
    try {
      expect(await f.start()).toBe(error);
    } finally {
      await f.host.stop();
    }
  }
});
