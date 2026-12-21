/**
 * The browser entry for ONE ACCOUNT'S PAGE (G4 U8, "Lives in"): the real `AccountDetail` over what a REAL accounts daemon answered.
 * `/fixture.json` holds the owner's account list and the identity links the daemon noticed itself (GitHub signs in through Google
 * alice, both live in `work`); a client replays those two answers, and "Forget this link" is taken by an in-page stand-in for the
 * daemon's DELETE that drops the edge from the replayed list and nothing else.
 *
 *   ?theme=<palette>-<mode>&account=GITHUB|GOOGLE
 *   &long=1  GITHUB also has two FORGOTTEN links whose sites differ only in their last word (synthetic long hosts, ...-east / ...-west)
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
const long = params.get('long') === '1';
const LONG_HOSTS = [
  { id: 'si_00000000000000e1', host: 'enterprise-authentication-internal-access-service-east.example.test' },
  { id: 'si_00000000000000e2', host: 'enterprise-authentication-internal-access-service-west.example.test' },
] as const;
const parsedList: AccountList = AccountListSchema.parse(made.list);
const parsedLinks: IdentityLinksView = IdentityLinksViewSchema.parse(made.links);
const githubSignIn = parsedList.signIns.find(each => each.account === 'GITHUB');
const list: AccountList =
  long && githubSignIn !== undefined
    ? {
        ...parsedList,
        accounts: parsedList.accounts.map(each =>
          each.id === 'GITHUB' ? { ...each, signIns: [...(each.signIns ?? []), ...LONG_HOSTS.map(h => h.id)] } : each,
        ),
        signIns: [
          ...parsedList.signIns,
          ...LONG_HOSTS.map(h => ({
            ...githubSignIn,
            id: h.id,
            place: { kind: 'site' as const, domains: [h.host], match: [] },
          })),
        ],
      }
    : parsedList;
let links: IdentityLinksView = long
  ? {
      ...parsedLinks,
      forgotten: [
        ...(parsedLinks.forgotten ?? []),
        ...LONG_HOSTS.map(h => ({ signIn: h.id, identity: 'work', forgottenAt: '2026-01-01T00:00:00.000Z' })),
      ],
    }
  : parsedLinks;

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
  archive: took,
  unarchive: took,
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
