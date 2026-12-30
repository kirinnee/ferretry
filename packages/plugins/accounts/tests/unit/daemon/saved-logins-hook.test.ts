/**
 * WHAT ACCOUNTS ANSWERS THE VAULT'S INPUT CARD (`input.saved:saved`, `saved-logins-hook.ts`): the listing, the one value
 * a field types, "Save as", the card order and the facts of a sign-in, over the real account store. A value is answered
 * only by `fill`, and nothing the Vault sends is trusted: a bad id or shape is refused with no value in the sentence.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import type { IdentityLinksDocument } from '../../../contract/routes/index.ts';
import { IdentityLinks } from '../../../daemon/lib/identity-links.ts';
import { IdentityObserver } from '../../../daemon/lib/identity-observer.ts';
import { AccountsSavedLogins } from '../../../daemon/lib/saved-logins-hook.ts';
import { AccountVault, LoginDirectory } from './lib.ts';
import { CLOCK, CountingSealed, FakeSecretCipher, MemoryLoginIndex } from './support.ts';

const PASSWORD = 'synthetic-card-password-UNIQUE';

/** The graph over memory, behind the same observer the daemon builds. */
function graph(logins: LoginDirectory) {
  let document: IdentityLinksDocument = { format: 1, links: [], proposals: [] };
  const links = new IdentityLinks({
    store: {
      read: async () => document,
      write: async next => {
        document = next;
      },
    },
    accounts: { listing: async () => await logins.accounts.list() },
    clock: CLOCK,
    redact: async text => text,
  });
  const identities = new IdentityObserver({
    links,
    accounts: logins.accounts,
    nowMs: () => Date.parse('2026-11-27T09:00:00.000Z'),
  });
  return { identities, document: () => document };
}

function world(over: { readonly vault?: false } = {}) {
  const index = new MemoryLoginIndex();
  const sealed = new CountingSealed();
  const cipher = new FakeSecretCipher();
  const logins = new LoginDirectory(index, sealed, cipher, CLOCK);
  const asked: (string | undefined)[] = [];
  const edges = graph(logins);
  const hook = new AccountsSavedLogins({
    logins,
    identities: edges.identities,
    ...(over.vault === false ? {} : { vault: new AccountVault(index, sealed, cipher) }),
    choice: {
      of: async sessionId => {
        asked.push(sessionId);
        return { defaults: {} };
      },
    },
  });
  return { index, hook, asked, edges, logins };
}

const refusal = async (work: Promise<unknown>) => (await work.catch((error: unknown) => error)) as Error;

describe('the saved logins Accounts offers the Vault’s input card', () => {
  it('should answer a listing without the recipe hosts the Vault’s strict schema does not know, though the owner’s summary says which hosts a recipe may run on', async () => {
    const w = world();
    await w.hook.save('GITHUB', 'GitHub', 'github.com', { username: 'kirinnee', password: PASSWORD }, 'new');
    const owner = await w.logins.accounts.list();
    // The owner's own summary carries the recipe's hosts (W1-15)...
    should(owner.signIns.some(each => each.recipeHosts !== undefined || each.recipeNeedsApproval === true)).equal(true);
    // ...and the Vault is never sent them: its strict copy of the listing refuses any key it does not know (the accounts int tests parse it for real).
    const told = await w.hook.listing();
    should(JSON.stringify(told)).not.containEql('recipeHosts');
    should(JSON.stringify(told)).not.containEql('recipeNeedsApproval');
  });

  it('should answer a listing without the suggestions that wait and the order of a recipe’s steps, so one waiting suggestion never empties a card', async () => {
    const w = world();
    await w.hook.save('GITHUB', 'GitHub', 'github.com', { username: 'kirinnee', password: PASSWORD }, 'new');
    const owner = await w.logins.accounts.list();
    // What the machine files under a sign-in when it proposes a recipe: steps, hosts and a pin the Vault's copy has no place for.
    const waiting = {
      ...owner,
      signIns: owner.signIns.map(each => ({
        ...each,
        recipeSteps: ['username', 'password'],
        proposals: [
          {
            id: 'prop_1',
            recipe: { steps: [{ kind: 'username', origin: 'https://github.com' }] },
            hosts: ['https://github.com'],
            pin: 'a'.repeat(64),
            agendaSession: 'session-1',
            why: 'The login of this site',
            sessionId: 'session-1',
            proposedAt: '2026-12-29T23:00:00.000Z',
          },
        ],
      })),
    };
    const hook = new AccountsSavedLogins({
      logins: { accounts: { list: async () => waiting } } as unknown as LoginDirectory,
      choice: {} as never,
    });
    const told = await hook.listing();
    should(told.signIns.length).equal(owner.signIns.length);
    for (const key of ['proposals', 'recipeSteps', 'prop_1', 'agendaSession', 'recipeHosts'])
      should(JSON.stringify(told)).not.containEql(key);
  });

  it('should not learn a browser identity from opening a value before delivery', async () => {
    const w = world();
    await w.hook.save('GITHUB', 'GitHub', 'github.com', { username: 'kirinnee', password: PASSWORD }, 'new');
    await w.hook.fill('GITHUB', 'password', 0);
    await w.hook.noticed({
      page: 'work-pg-1',
      lifetime: 'lifetime-1',
      identity: 'work',
      host: 'github.com',
      trail: ['github.com'],
      moved: true,
      at: '2026-11-27T09:00:00.000Z',
    });
    should(w.edges.document().links).eql([]);
  });

  it('should note a fill and, when Browsers reports the page moved on, record the sign-in in that identity, with no value', async () => {
    const w = world();
    await w.hook.save('GITHUB', 'GitHub', 'github.com', { username: 'kirinnee', password: PASSWORD }, 'new');
    const [signIn] = (await w.hook.listing()).signIns;
    await w.hook.fill('GITHUB', 'password', 0);

    await w.hook.noticed({
      kind: 'filled',
      account: 'GITHUB',
      page: 'work-pg-1',
      lifetime: 'lifetime-1',
      host: 'github.com',
      at: '2026-11-27T09:00:00.000Z',
    });

    await w.hook.noticed({
      page: 'work-pg-1',
      lifetime: 'lifetime-1',
      identity: 'work',
      host: 'github.com',
      trail: ['github.com'],
      moved: true,
      at: '2026-11-27T09:00:00.000Z',
    });

    const links = w.edges.document().links;
    should(links.map(link => [link.signIn, link.identity, link.how])).eql([[signIn?.id, 'work', 'filled']]);
    should(JSON.stringify(w.edges.document())).not.containEql(PASSWORD);
    should(JSON.stringify(w.edges.document())).not.containEql('kirinnee');
  });

  it('should list what "Save as" kept and answer each field’s value only to fill', async () => {
    const w = world();

    await w.hook.save('GITHUB', 'GitHub', 'github.com', { username: 'kirinnee', password: PASSWORD }, 'new');
    const listing = await w.hook.listing();

    should(listing.accounts.map(each => each.id)).eql(['GITHUB']);
    should(JSON.stringify(listing)).not.containEql(PASSWORD);
    should(await w.hook.fill('GITHUB', 'username', 0)).equal('kirinnee');
    should(await w.hook.fill('GITHUB', 'password', 0)).equal(PASSWORD);
  });

  it('should fold what the daemon saw after a submit into the sign-in, and ignore a use of a key that is gone', async () => {
    const w = world();
    await w.hook.save('GITHUB', 'GitHub', 'github.com', { username: 'kirinnee', password: PASSWORD }, 'new');
    const [signIn] = (await w.hook.listing()).signIns;

    await w.hook.observeSignIn(signIn?.id ?? '', {
      at: 'github.com',
      surface: 'page',
      identity: '0123456789abcdef',
      masked: true,
      noEchoAfterSubmit: false,
      navigatedAway: true,
      secondFactor: 'none',
      tapped: true,
    });
    await w.hook.observeSignIn(signIn?.id ?? '', { at: 'github.com', surface: 'page', identity: '0123456789abcdef' });
    await w.hook.observeSignIn(signIn?.id ?? '', {
      at: 'github.com',
      surface: 'page',
      identity: '0123456789abcdef',
      by: 'F-session-1',
    });
    should(
      await refusal(
        w.hook.observeSignIn(signIn?.id ?? '', {
          at: 'github.com',
          surface: 'page',
          identity: '0123456789abcdef',
          by: 'a\nb',
        }),
      ),
    ).not.be.undefined();
    await w.hook.checkedByUse('GITHUB', 'tf_0123456789ab', true);
    // A hand-picked use: names are clipped to what a use may hold, never refused as a whole.
    await w.hook.usedPassword('GITHUB', { by: 'you', where: 'other.example' });
    await w.hook.usedPassword('GITHUB', { by: 'b'.repeat(80), where: 'w'.repeat(300) });
    const uses = (await w.logins.accounts.historyOf('GITHUB')).uses;
    should(uses.slice(0, 2).map(use => [use.by.length, use.where.length])).eql([
      [64, 253],
      [3, 13],
    ]);

    const after = await w.hook.listing();
    should(after.signIns[0]?.observed?.map(each => each.at)).eql(['github.com']);
  });

  it('should answer who is asking from the daemon’s own order and nothing from the Vault’s side', async () => {
    const w = world();

    should(await w.hook.choice('s1')).eql({ defaults: {} });
    should(w.asked).eql(['s1']);
  });

  it('should hand the Vault the grants it was built with, and none when it was built with none', () => {
    const grants = { enabled: () => true } as never;
    const index = new MemoryLoginIndex();
    const sealed = new CountingSealed();
    const cipher = new FakeSecretCipher();
    const logins = new LoginDirectory(index, sealed, cipher, CLOCK);
    const choice = { of: async () => ({}) };

    should(new AccountsSavedLogins({ logins, choice, grants }).grants()).equal(grants);
    should(new AccountsSavedLogins({ logins, choice }).grants()).equal(undefined);
  });

  it('should refuse a value when it keeps none, and an id or role that is not one, naming no value', async () => {
    const none = world({ vault: false });
    const w = world();
    await w.hook.save('GITHUB', 'GitHub', undefined, { username: 'kirinnee', password: PASSWORD });

    const noVault = await refusal(none.hook.fill('GITHUB', 'password', 0));
    const badId = await refusal(w.hook.fill('not an id!', 'password', 0));
    const badRole = await refusal(w.hook.fill('GITHUB', 'seed' as never, 0));
    const badFactor = await refusal(w.hook.fill('GITHUB', 'totp', 0, { factor: 'nope' }));
    const extra = await refusal(w.hook.save('GITHUB', 'GitHub', undefined, { username: 'a', note: PASSWORD } as never));
    const badMode = await refusal(w.hook.save('GITHUB', 'GitHub', undefined, {}, 'merge' as never));
    const badSeen = await refusal(w.hook.observeSignIn('si_0123456789abcdef', { at: 7, secret: PASSWORD }));
    const badSignIn = await refusal(
      w.hook.observeSignIn('nope', { at: 'github.com', surface: 'page', identity: '0123456789abcdef' }),
    );
    const badAccount = await refusal(w.hook.checkedByUse('not an id!', 'tf_0123456789ab', true));
    const badKey = await refusal(w.hook.checkedByUse('GITHUB', 'nope', true));
    const badUse = await refusal(w.hook.usedPassword('not an id!', { by: 'you', where: 'x.example' }));

    should(noVault.message).equal('Accounts keeps no values, so nothing was typed.');
    for (const error of [
      noVault,
      badId,
      badRole,
      badFactor,
      extra,
      badMode,
      badSeen,
      badSignIn,
      badAccount,
      badKey,
      badUse,
    ]) {
      should(error).be.an.Error();
      should(error.message).not.containEql(PASSWORD);
    }
  });
});
