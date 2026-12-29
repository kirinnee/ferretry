/**
 * The browser entry for THE STEPS FERRETRY KEEPS FOR SITES: the real Accounts screen with its quiet part under the rest,
 * answered by an in-page stand-in for the daemon (made-up accounts and addresses only).
 *
 *   ?theme=<palette>-<mode>   ?ways=none|one|many
 */
import { createRoot } from 'react-dom/client';
import { AccountsSurface } from '../../../../app/features/accounts/accounts-surface.tsx';
import { list } from '../../../support/app/accounts-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const HOUR = 3_600_000;
const ago = (hours: number): string => new Date(Date.now() - hours * HOUR).toISOString();
const steps = (origin: string, kinds: readonly string[], codeFrom?: string) =>
  kinds.map(kind => ({ origin, kind, ...(kind === 'code' && codeFrom !== undefined ? { codeFrom } : {}) }));
const LONG = 'https://sign-in.a-very-long-name-for-a-made-up-service.internal.example.com:8443';
const MANY = [
  {
    start: 'https://login.example.com',
    steps: steps('https://login.example.com', ['username', 'password', 'code'], 'app'),
    workedAt: ago(2),
  },
  {
    start: 'https://accounts.example.org',
    steps: steps('https://accounts.example.org', ['login', 'phone']),
    workedAt: ago(30),
  },
  { start: LONG, steps: steps(LONG, ['username', 'password', 'code', 'person'], 'sms'), workedAt: ago(24 * 9) },
];
const which = params.get('ways') ?? 'many';
const ways = which === 'none' ? [] : which === 'one' ? MANY.slice(0, 1) : MANY;

const client = {
  call: async (route: string, init?: { query?: { start: string } }) => {
    if (route === 'GET /v1/accounts') return list();
    if (route === 'GET /v1/accounts/look-alike') return { v: 1, groups: [] };
    if (route === 'GET /v1/accounts/sign-in-ways') return { v: 1, ways };
    if (route === 'DELETE /v1/accounts/sign-in-ways') return { start: init?.query?.start, forgotten: true };
    throw new Error(`the picture asks nothing of ${route}`);
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto flex max-w-[640px] flex-col gap-4 p-4" data-scene-ready="">
      <AccountsSurface client={client as never} />
    </div>,
  );
