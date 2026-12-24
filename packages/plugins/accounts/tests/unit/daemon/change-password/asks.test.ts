import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { signInApprovalKey, signInApprovalRefOfKey } from '../../../../contract/index.ts';
import type { PasswordChangeId } from '../../../../contract/routes/index.ts';
import { PasswordChangeAsksAdapter, SignInApprovalAsks } from '../../../../daemon/lib/sign-in-approval/asks.ts';

/** W4-1b: the ask a password change raises: its key names the request by id alone, one task however often it is raised. */
const CHANGE = `pc_${'a'.repeat(24)}` as PasswordChangeId;
const words = {
  id: CHANGE,
  ferretDoes: 'wants to change a password',
  why: 'A yes changes the password of GitHub work on github.com.',
  context: 'GitHub work on github.com.',
  howToResolve: 'Open it.',
};

function asksWorld() {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  return { store, view, adapter: new PasswordChangeAsksAdapter(new SignInApprovalAsks(view), view) };
}

describe("a password change's ask", () => {
  it('should name the request by id alone and read back from its key', () => {
    should(signInApprovalKey({ kind: 'password-change', change: CHANGE })).equal(`accounts.password-change:${CHANGE}`);
    should(signInApprovalRefOfKey(`accounts.password-change:${CHANGE}`)).eql({
      kind: 'password-change',
      change: CHANGE,
    });
    should(signInApprovalRefOfKey('accounts.password-change:nope')).equal(undefined);
  });

  it('should raise ONE task however often the same request is raised, and close it', async () => {
    const { adapter, store } = asksWorld();
    const first = await adapter.raise('f1', words);
    const again = await adapter.raise('f1', words);
    should(first.ok && again.ok && first.id === again.id).equal(true);
    should([...store.asks.values()].filter(ask => ask.full.state === 'open')).have.length(1);
    if (first.ok) await adapter.close(first.id, 'approved', 'Answered.');
    should([...store.asks.values()].filter(ask => ask.full.state === 'open')).have.length(0);
  });

  it('should list the open changes, and only changes', async () => {
    const { adapter, view } = asksWorld();
    const raised = await adapter.raise('f1', words);
    await new SignInApprovalAsks(view).raise('f1', {
      key: `accounts.phone-approval:pa_${'b'.repeat(24)}`,
      kind: 'task',
      subject: 'other',
      why: 'w',
      context: 'c',
      howToResolve: 'h',
    });
    const open = await adapter.openChanges();
    should(open).have.length(1);
    should(raised.ok && open[0]?.id === raised.id).equal(true);
  });
});

describe('listing the open changes across pages', () => {
  it('should follow the cursor to the next page and keep only the changes', async () => {
    const asked: (string | undefined)[] = [];
    const keys: Record<string, string> = {
      T1: `accounts.password-change:${CHANGE}`,
      T2: `accounts.phone-approval:pa_${'b'.repeat(24)}`,
      T3: `accounts.password-change:pc_${'c'.repeat(24)}`,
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
    const adapter = new PasswordChangeAsksAdapter(new SignInApprovalAsks({} as never), reads as never);
    should(await adapter.openChanges()).eql([{ id: 'T1' }, { id: 'T3' }]);
    should(asked).eql([undefined, 'page-2']);
  });
});
