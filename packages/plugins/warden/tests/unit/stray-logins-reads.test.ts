import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import type { WardenFleetSession } from '../../daemon/lib/index.ts';
import { currentStrayTarget, failingLogins, knownStrayLogins, loginRenewer } from '../../daemon/stray-logins.ts';

/** What the catcher reads: the recorded `login-ended` screen, the ferret's login and Logins' sign-in counter. */
const session = (id: string): WardenFleetSession =>
  ({ config: { id, mode: 'auto', teammate: id }, state: { status: 'running' } }) as unknown as WardenFleetSession;

const screen = (kind: string) => ({
  dialog: { id: '0123456789abcdef', harness: 'claude', kind, title: 'x', options: [], escape: 'dismiss' },
});

function reads(options: {
  readonly login?: string;
  readonly runtime?: string;
  readonly state?: 'idle' | 'stopped';
  readonly kind?: string;
  readonly rows?: readonly object[] | undefined;
  readonly gone?: boolean;
}) {
  const ferrets = new FakeFerrets();
  ferrets.add({
    id: ferretId('f1'),
    state: options.state ?? 'idle',
    ...(options.login === undefined ? {} : { login: options.login as never }),
    ...(options.runtime === undefined ? {} : { runtime: options.runtime as never }),
  });
  ferrets.setPrompt(ferretId('f1'), screen(options.kind ?? 'login-ended'));
  const runtimes = fakeRuntimes();
  const asked: string[] = [];
  return async () =>
    await failingLogins({
      ferrets: options.gone ? { prompt: async id => await ferrets.prompt(id), get: async () => undefined } : ferrets,
      fleet: async () => [session('f1')],
      logins: () =>
        'rows' in options && options.rows === undefined
          ? undefined
          : {
              list: async () => {
                asked.push('list');
                return { logins: options.rows ?? [{ id: 'work', signInCounter: 3 }] };
              },
            },
      runtimes: () =>
        options.runtime === undefined
          ? undefined
          : { ...runtimes, catalog: async () => [{ name: 'claude-work', credential: { id: 'work' } }] as never },
    });
}

describe('the stray-login catcher’s reads', () => {
  it('should name a ferret on a login-ended screen with its login and sign-in', async () => {
    should(await reads({ login: 'work' })()).eql([{ ferret: 'f1', login: 'work', signIn: 3 }]);
  });

  it('should take the runtime’s login when the ferret names none, and leave an unstated sign-in unknown', async () => {
    should(await reads({ runtime: 'claude-work', rows: [{ id: 'work' }] })()).eql([{ ferret: 'f1', login: 'work' }]);
  });

  it('should name nobody for a stopped ferret, a gone one, an unknown login, another screen or no Logins', async () => {
    should(await reads({ login: 'work', state: 'stopped' })()).eql([]);
    should(await reads({ login: 'work', gone: true })()).eql([]);
    should(await reads({ login: 'elsewhere' })()).eql([]);
    should(await reads({})()).eql([]);
    should(await reads({ login: 'work', kind: 'update' })()).eql([]);
    should(await reads({ login: 'work', rows: undefined })()).eql([]);
  });

  it('should offer a renewal only when Logins does, and answer its outcome word', async () => {
    // Arrange
    const list = async () => ({ logins: [] });
    const renewNow = async (login: string, asked: { readonly reporter: string }) => ({
      outcome: `${login}/${asked.reporter}`,
    });

    // Act
    const renew = loginRenewer(() => ({ list, renewNow }))();

    // Assert
    should(await renew?.('work', 'f1')).equal('work/f1');
    should(loginRenewer(() => ({ list }))()).equal(undefined);
    should(loginRenewer(() => undefined)()).equal(undefined);
  });
});

describe('fresh stray-login targets and authoritative removal', () => {
  it('should read live login and counter, including runtime fallback, and refuse unavailable targets', async () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('f1'), state: 'idle', runtime: 'claude-work' as never });
    ferrets.setPrompt(ferretId('f1'), screen('login-ended'));
    const runtimes = fakeRuntimes();
    const deps = {
      ferrets,
      logins: () => ({ list: async () => ({ logins: [{ id: 'work', signInCounter: 3 }] }) }),
      runtimes: () => ({
        ...runtimes,
        catalog: async () => [{ name: 'claude-work', credential: { id: 'work' } }] as never,
      }),
    };
    should(await currentStrayTarget(deps, 'f1')).eql({ login: 'work', signIn: 3 });
    should(
      await currentStrayTarget({ ...deps, logins: () => ({ list: async () => ({ logins: [{ id: 'work' }] }) }) }, 'f1'),
    ).eql({ login: 'work' });
    should(await currentStrayTarget({ ...deps, logins: () => undefined }, 'f1')).equal(undefined);
    should(await currentStrayTarget({ ...deps, runtimes: () => undefined }, 'f1')).equal(undefined);
    should(await currentStrayTarget(deps, 'gone')).equal(undefined);
    ferrets.add({ id: ferretId('f1'), state: 'stopped', login: 'work' as never });
    should(await currentStrayTarget(deps, 'f1')).equal(undefined);
    should(await currentStrayTarget({ ...deps, ferrets: { get: async id => await ferrets.get(id) } }, 'f1')).equal(
      undefined,
    );
    ferrets.add({ id: ferretId('f1'), state: 'idle', login: 'work' as never });
    should(await currentStrayTarget({ ...deps, runtimes: () => undefined }, 'f1')).eql({ login: 'work', signIn: 3 });
  });
  it('should require a current readable login-ended prompt before renewal', async () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: ferretId('f1'), state: 'idle', login: 'work' as never });
    const deps = {
      ferrets,
      logins: () => ({ list: async () => ({ logins: [{ id: 'work', signInCounter: 3 }] }) }),
      runtimes: () => undefined,
    };
    should(await currentStrayTarget(deps, 'f1')).equal(undefined);
    ferrets.setPrompt(ferretId('f1'), screen('update'));
    should(await currentStrayTarget(deps, 'f1')).equal(undefined);
    ferrets.setPrompt(ferretId('f1'), screen('login-ended'));
    should(await currentStrayTarget(deps, 'f1')).eql({ login: 'work', signIn: 3 });
    should(
      await currentStrayTarget(
        {
          ...deps,
          ferrets: {
            get: async id => await ferrets.get(id),
            prompt: async () => {
              throw new Error('unreadable');
            },
          },
        },
        'f1',
      ),
    ).equal(undefined);
  });
  it('should prune only from an authoritative login inventory, never an absent or failed one', async () => {
    should([...((await knownStrayLogins({ list: async () => ({ logins: [{ id: 'work' }] }) })) ?? [])]).eql(['work']);
    should(await knownStrayLogins(undefined)).equal(undefined);
    should(
      await knownStrayLogins({
        list: async () => {
          throw new Error('unavailable');
        },
      }),
    ).equal(undefined);
  });
});
