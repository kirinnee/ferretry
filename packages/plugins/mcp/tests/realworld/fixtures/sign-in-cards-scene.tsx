/** Throwaway scene: the three sign-in request cards (MCP, Logins, GitHub) drawn from the real kinds over a fake client with made-up words. ?theme=<family>-<mode>  ?long=1 */
import { createRoot } from 'react-dom/client';
import type { RequestCard } from '@ferretry/app';
import { mcpSignInKind } from '../../../app/features/sign-in-request/sign-in-request-kind.tsx';
import { loginSignInKind } from '../../../../logins/app/features/sign-in-request/sign-in-request-kind.tsx';
import { gitSignedOutKind } from '../../../../git-accounts/app/features/sign-in-request/sign-in-request-kind.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = 'studio';
const long = params.get('long') === '1';

const AT = '2026-12-28T20:00:00.000Z';
const fakeClient = (rows: readonly object[], wholes: Record<string, object>) =>
  ({
    call: async (route: string, init?: { params?: { ask?: string } }): Promise<unknown> =>
      route === 'GET /v1/agenda/asks' ? { rows } : (wholes[init?.params?.ask ?? ''] as unknown),
  }) as never;

const name = long ? 'Linear workspace with a very long name that goes on and on and on' : 'Linear';
const mcp = mcpSignInKind(
  fakeClient([{ id: 'A1', raiser: 'mcp', at: AT }], {
    A1: { title: `Sign in again: ${name}`, why: `${name} refused to renew its sign-in. Sign in again; your other tools keep working.`, raiseKey: 'mcp.sign-in:a:b:1', state: 'open', version: 1 },
  }),
  () => undefined,
);
const logins = loginSignInKind(
  fakeClient([{ id: 'A2', raiser: 'logins', urgency: 2, at: AT }], {
    A2: { title: 'claude-4 needs signing in again', why: 'Sign it in again in Settings › Logins. 2 ferrets are waiting for it.', raiseKey: 'logins.login-ended:claude-4:3', state: 'open', version: 1 },
  }),
  () => undefined,
);
const git = gitSignedOutKind(
  fakeClient([{ id: 'A3', raiser: 'git-accounts', type: 'notice', at: AT }], {
    A3: { title: 'GitHub @octo-fixture needs signing in', why: 'Ferrets cannot push or open pull requests with it. Sign it in again in Settings › GitHub.', raiseKey: 'git-accounts.signed-out:acct:1', state: 'open', version: 1 },
  }),
  () => undefined,
);

const cards: RequestCard[] = [...(await mcp.list()), ...(await logins.list()), ...(await git.list())];
createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }} data-scene="sign-in-cards">
    {cards.map(card => (
      <section key={card.key} data-card={card.key} style={{ border: '1px solid currentColor', borderRadius: 12, padding: 16 }}>
        <h2 style={{ margin: '0 0 12px', fontSize: 16 }}>{card.title}</h2>
        {card.render({ onDone: () => undefined, onRefresh: () => undefined })}
      </section>
    ))}
  </div>,
);
