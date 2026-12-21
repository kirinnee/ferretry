/**
 * The browser entry for THE ACCOUNTS LIST AND THE KINDS (W3-1 part 2): the real `AccountsSurface` over an in-page stand-in for
 * the daemon (synthetic accounts only). The stand-in keeps the list: favourites, tags and archive change it and a read shows
 * it, and a sealed value is only ever a flag, as the real wire is.
 *
 *   ?theme=<palette>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { AccountsSurface } from '../../../../app/features/accounts/accounts-surface.tsx';
import { type AccountList, AccountListSchema, AccountSummarySchema } from '../../../../contract/routes/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// A page, not an app shell: let the page grow and scroll, so a long account page is drawn whole.
document.documentElement.style.cssText = 'height:auto;overflow:auto';
document.body.style.cssText = 'height:auto;overflow:auto';

const AT = '2026-10-31T10:00:00.000Z';
const base = (id: string, label: string, over: object = {}) => ({
  id,
  label,
  kind: 'login',
  fields: { password: true },
  factors: [],
  signIns: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
let list: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    base('GITHUB', 'GitHub work', {
      username: 'kirin',
      tags: ['dev', 'work'],
      favourite: true,
      signIns: ['si_0000000000000001'],
    }),
    base('OPENAI', 'OpenAI production key with a long name that must wrap', {
      kind: 'api-key',
      tags: ['ai', 'production', 'billing-owner'],
      extras: [
        { id: 'xf_00000001', label: 'Organisation', sealed: false, text: 'acme-org' },
        { id: 'xf_00000002', label: 'Admin token', sealed: true },
      ],
    }),
    base('BACKUP', 'GitHub recovery codes', {
      kind: 'recovery-codes',
      fields: { password: false },
      recoveryCodes: { total: 10, left: 8 },
    }),
    base('MEMO', 'Safe room note', { kind: 'secure-note', fields: { password: false }, note: { sealed: true } }),
    base('AUTH', 'Authenticator seed', {
      kind: 'authenticator',
      fields: { password: false },
      factors: [
        {
          id: 'tf_000000000002',
          kind: 'totp',
          label: 'App',
          addedAt: AT,
          addedBy: 'owner',
          automatic: true,
          params: { algorithm: 'SHA1', digits: 6, period: 30 },
        },
      ],
    }),
    base('DEPLOY', 'Deploy key for the build boxes', {
      kind: 'ssh-key',
      fields: { password: false },
      ssh: {
        publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI${'A'.repeat(43)} ferretry`,
        fingerprint: `SHA256:${'q'.repeat(43)}`,
        servers: [
          {
            id: 'ss_00000001',
            user: 'deploy',
            host: 'build-box-long-name.internal.example.com',
            port: 2200,
            target: 'deploy@build-box-long-name.internal.example.com:2200',
            pinned: [{ type: 'ssh-ed25519', fingerprint: `SHA256:${'z'.repeat(43)}` }],
          },
          { id: 'ss_00000002', user: 'root', host: '10.0.0.7', target: 'root@10.0.0.7', pinned: [] },
        ],
      },
    }),
    base('OLD', 'Old VPN', { archived: true, tags: ['work'] }),
  ],
  signIns: [
    {
      id: 'si_0000000000000001',
      account: 'GITHUB',
      place: { kind: 'site', domains: ['github.com'], match: [] },
      method: { kind: 'password' },
      createdAt: AT,
      updatedAt: AT,
    },
  ],
});
const change = (id: string, edit: (account: AccountList['accounts'][number]) => object) => {
  const found = list.accounts.find(each => each.id === id);
  if (found === undefined) throw new Error('no such account');
  const next = AccountSummarySchema.parse({ ...found, ...edit(found) });
  list = { ...list, accounts: list.accounts.map(each => (each.id === id ? next : each)) };
  return next;
};

const client = {
  call: async (
    route: string,
    init?: { params?: { id: string }; body?: Record<string, unknown>; query?: Record<string, string> },
  ) => {
    const id = init?.params?.id ?? '';
    const body = init?.body ?? {};
    if (route === 'GET /v1/accounts') return list;
    if (route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (route === 'GET /v1/accounts/switches') return { switches: {} };
    if (route === 'POST /v1/accounts/:id/archive') return change(id, () => ({ archived: true }));
    if (route === 'POST /v1/accounts/:id/unarchive')
      return change(id, ({ archived: _a, ...rest }) => ({ ...rest, archived: undefined }));
    if (route === 'PUT /v1/accounts/:id')
      return change(id, () => ({
        ...(body.favourite === undefined ? {} : { favourite: body.favourite === true ? true : undefined }),
        ...(body.tags === undefined ? {} : { tags: body.tags ?? undefined }),
      }));
    if (route === 'GET /v1/accounts/:id/ssh-servers/:server/host-key')
      return {
        server: 'ss_00000002',
        seen: [{ type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5', fingerprint: `SHA256:${'m'.repeat(43)}` }],
      };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-[760px] p-4" data-scene-ready="">
      <AccountsSurface client={client as never} />
    </div>,
  );
