/**
 * The browser entry for ONE ACCOUNT'S PAGE (G4 U8, "Lives in"): the real `AccountDetail` over what a REAL accounts daemon answered.
 * `/fixture.json` holds the owner's account list and the identity links the daemon noticed itself (GitHub signs in through Google
 * alice, both live in `work`); a client replays those two answers, and "Forget this link" is taken by an in-page stand-in for the
 * daemon's DELETE that drops the edge from the replayed list and nothing else.
 *
 *   ?theme=<palette>-<mode>&account=GITHUB|GOOGLE
 */
import { createRoot } from 'react-dom/client';
import {
  type AccountList,
  AccountListSchema,
  type IdentityLinksView,
  IdentityLinksViewSchema,
} from '../../../../contract/routes/index.ts';
import { AccountDetail } from '../../../../app/features/accounts/account-detail.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const made = (await (await fetch('/fixture.json')).json()) as { list: unknown; links: unknown };
const list: AccountList = AccountListSchema.parse(made.list);
let links: IdentityLinksView = IdentityLinksViewSchema.parse(made.links);

const client = {
  call: async (route: string, init?: { params?: { signIn: string; identity: string } }) => {
    if (route === 'GET /v1/accounts/identity-links') return links;
    if (route === 'DELETE /v1/accounts/sign-ins/:signIn/identity-links/:identity') {
      const gone = init?.params;
      links = {
        ...links,
        links: links.links.filter(row => !(row.signIn === gone?.signIn && row.identity === gone?.identity)),
      };
      return { signIn: gone?.signIn, identity: gone?.identity, forgotten: true };
    }
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const took = async (): Promise<boolean> => true;
const ops = {
  putAccount: took,
  removeAccount: took,
  addSignIn: took,
  putSignIn: took,
  removeSignIn: took,
  decide: took,
  addKey: took,
  removeKey: took,
  merge: took,
  apart: took,
  setDefault: took,
};

const account = list.accounts.find(each => each.id === (params.get('account') ?? 'GITHUB'));
const root = document.getElementById('root');
if (root !== null && account !== undefined)
  createRoot(root).render(
    <div className="mx-auto max-w-[640px] p-4" data-scene-ready="">
      <section className="kt-panel p-panel">
        <AccountDetail
          account={account}
          accounts={list.accounts}
          addKey={undefined}
          busy={false}
          client={client as never}
          error={null}
          onClosed={() => undefined}
          onOpenSite={() => undefined}
          onSaved={() => undefined}
          onTab={() => undefined}
          ops={ops}
          signIns={list.signIns.filter(signIn => signIn.account === account.id)}
          tab="details"
          withKeys={false}
        />
      </section>
    </div>,
  );
