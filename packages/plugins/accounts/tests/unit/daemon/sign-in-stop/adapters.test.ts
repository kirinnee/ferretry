import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { signInApprovalKey, signInApprovalRefOfKey } from '../../../../contract/index.ts';
import { AsksSignInStopNotifier, signInStopTellSendId } from '../../../../daemon/adapters/sign-in-stop/notifier.ts';
import { holdsOwner } from '../../../../daemon/lib/owner-hold.ts';
import { IdentityRecovery } from '../../../../daemon/lib/recovery.ts';
import { SignInApprovalAsks, SignInStopAsksAdapter } from '../../../../daemon/lib/sign-in-approval/asks.ts';
import type { SignInStopId } from '../../../../contract/routes/index.ts';

/**
 * W1-17, the seams a stopped sign-in crosses: its ask key (an id only), the one task it raises and closes, the words it tells a
 * ferret, the guide's `stopped` that carries a machine stop to Accounts, and the Warden's hold.
 */

const STOP = `ss_${'a'.repeat(24)}` as SignInStopId;

function asksWorld() {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const adapter = new SignInStopAsksAdapter(new SignInApprovalAsks(view), view);
  return { store, view, adapter };
}

const words = {
  id: STOP,
  ferretDoes: 'stopped signing in',
  why: 'It stopped signing in to github.com.',
  context: 'It stopped at the code step.',
  howToResolve: 'Open it.',
};

describe('a stopped sign-in’s ask', () => {
  it('should name the stop by id alone and read back from its key', () => {
    should(signInApprovalKey({ kind: 'sign-in-stop', stop: STOP })).equal(`accounts.sign-in-stop:${STOP}`);
    should(signInApprovalRefOfKey(`accounts.sign-in-stop:${STOP}`)).eql({ kind: 'sign-in-stop', stop: STOP });
    should(signInApprovalRefOfKey('accounts.sign-in-stop:not-a-stop')).equal(undefined);
  });

  it('should raise ONE task about the ferret, however often the same stop is raised', async () => {
    const { adapter, store } = asksWorld();

    const first = await adapter.raise('f1', words);
    const again = await adapter.raise('f1', words);

    should(first.ok && again.ok && first.id === again.id).equal(true);
    should([...store.asks.values()].filter(ask => ask.full.state === 'open')).have.length(1);
  });

  it('should list the open stops, and only stops, so a restart can close the ones nobody can answer', async () => {
    const { adapter, view } = asksWorld();
    const raised = await adapter.raise('f1', words);
    await new SignInApprovalAsks(view).raise('f1', {
      key: 'accounts.phone-approval:pa_' + 'b'.repeat(24),
      kind: 'task',
      subject: 'other',
      why: 'w',
      context: 'c',
      howToResolve: 'h',
    });

    const open = await adapter.openStops();

    should(open).eql([{ id: raised.ok ? raised.id : '' }]);
  });

  it('should close the ask with the reason and note it is given, and close it only once', async () => {
    const { adapter, store } = asksWorld();
    const raised = await adapter.raise('f1', words);
    if (!raised.ok) throw new Error('not raised');

    await adapter.close(raised.id, 'withdrawn', 'The owner stopped the sign-in.');
    await adapter.close(raised.id, 'withdrawn', 'The owner stopped the sign-in.');

    should([...store.asks.values()].filter(ask => ask.full.state === 'open')).have.length(0);
  });
});

describe('telling the ferret', () => {
  it('should send once per stop, in the service’s own words', async () => {
    const sent: { ferret: string; message: string; id: string | undefined }[] = [];
    const notifier = new AsksSignInStopNotifier({
      tell: async (ferret: string, message: string, id?: string) => void sent.push({ ferret, message, id }),
    } as never);

    await notifier.tell('f1', STOP, 'stopped');

    should(sent).eql([{ ferret: 'f1', message: 'stopped', id: signInStopTellSendId('f1', STOP) }]);
  });

  it('should tell nobody, quietly, when the ferret cannot be told', async () => {
    await new AsksSignInStopNotifier({} as never).tell('f1', STOP, 'stopped');
    await new AsksSignInStopNotifier({
      tell: async () => {
        throw new Error('busy');
      },
    } as never).tell('f1', STOP, 'stopped');
  });
});

describe('the guide carries a machine stop to Accounts', () => {
  const guide = (stopped?: (ask: never) => Promise<unknown>) =>
    new IdentityRecovery({
      links: { links: async () => [] },
      accounts: { list: async () => ({ accounts: [], signIns: [] }) as never },
      audit: async () => undefined,
      providerHosts: {},
      ...(stopped === undefined ? {} : { stopped: stopped as never }),
    });

  it('should hand the stop over with the host lower-cased and give back the one request', async () => {
    const seen: unknown[] = [];
    const raised = { request: 'A9', choice: Promise.resolve('stop' as const) };

    const answer = await guide(async ask => (seen.push(ask), raised)).stopped?.({
      ferret: 'f1',
      identity: 'work',
      host: 'Site.Example',
      step: 'code',
      why: 'a screen it could not read',
    });

    should(answer).equal(raised);
    should(seen).eql([
      { ferret: 'f1', identity: 'work', host: 'site.example', step: 'code', why: 'a screen it could not read' },
    ]);
  });

  it('should raise nothing when nothing is wired, or when raising fails', async () => {
    const ask = { ferret: 'f1', identity: 'work', host: 'site.example', step: 'code', why: 'why' };

    should(await guide().stopped?.(ask)).equal(undefined);
    should(
      await guide(async () => {
        throw new Error('no asks');
      }).stopped?.(ask),
    ).equal(undefined);
  });
});

describe('the Warden’s hold', () => {
  const clear = {
    inputCardOpen: () => false,
    phoneApprovalOpen: () => false,
    planAwaitingOwner: () => false,
    heldSecrets: () => 0,
  };

  it('should count a ferret with an open stop as waiting on the owner', () => {
    should(holdsOwner({ ...clear, signInStopOpen: id => id === 'f1' }, 'f1')).equal(true);
    should(holdsOwner({ ...clear, signInStopOpen: id => id === 'f1' }, 'f2')).equal(false);
  });

  it('should not need the read at all', () => {
    should(holdsOwner(clear, 'f1')).equal(false);
  });
});

describe('listing the open stops across pages', () => {
  it('should follow the cursor to the next page and keep only the stops', async () => {
    const asked: (string | undefined)[] = [];
    const keys: Record<string, string> = {
      T1: `accounts.sign-in-stop:${STOP}`,
      T2: 'accounts.phone-approval:pa_' + 'b'.repeat(24),
      T3: `accounts.sign-in-stop:ss_${'c'.repeat(24)}`,
    };
    const reads = {
      find: async (query: { cursor?: string }) => {
        asked.push(query.cursor);
        return query.cursor === undefined
          ? { rows: [{ id: 'T1' }, { id: 'T2' }], next: 'page-2' }
          : { rows: [{ id: 'T3' }], next: null };
      },
      show: async (id: string) => ({ id, raiseKey: keys[id] }),
    };
    const adapter = new SignInStopAsksAdapter(new SignInApprovalAsks({} as never), reads as never);

    should(await adapter.openStops()).eql([{ id: 'T1' }, { id: 'T3' }]);
    should(asked).eql([undefined, 'page-2']);
  });
});
