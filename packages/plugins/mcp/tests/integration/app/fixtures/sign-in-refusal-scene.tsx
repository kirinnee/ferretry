/**
 * The REAL sign-in sheet over a fake machine whose finish route answers with the REAL `checkCallback` sentence, so the
 * picture shows exactly what a person reads after pasting an address that is not the callback (owner report: a
 * Supabase-backed server, Mobbin).
 *
 *   ?theme=<family>-<mode>&view=provider-page|provider-refused|local-pwa-refused|paste-way|paste-way-refused
 */
import { DaemonCallError } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { McpSignInSheet } from '../../../../app/views/sign-in-sheet.tsx';
import { checkCallback } from '../../../../daemon/lib/oauth/callback.ts';
import { mcpFlow, scriptedClient } from '../../../unit/app/mcp-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'provider-page';

const PWA = 'https://ferretry.example.test/oauth/mcp-callback/1595b87d44f2e151';
const LOOPBACK = 'http://localhost:49152/callback';
const LOCAL_PWA = 'http://localhost:4173/oauth/mcp-callback/1595b87d44f2e151';
const pasteWay = view === 'paste-way' || view === 'paste-way-refused';
const redirectUri = pasteWay ? LOOPBACK : view === 'local-pwa-refused' ? LOCAL_PWA : PWA;
const expectation = {
  mode: pasteWay ? ('paste' as const) : ('pwa' as const),
  redirectUri,
  state: 'scene-state',
  issuer: 'https://ujasntkfphywizsdaapi.supabase.co/auth/v1',
  requireIss: false,
  serverUrl: 'https://mobbin.com/mcp',
  authorizeUrl: 'https://ujasntkfphywizsdaapi.supabase.co/auth/v1/oauth/authorize?client_id=scene',
};

const client = scriptedClient({
  'POST /v1/mcp/auth/flows/:flowId': (call: { readonly body?: unknown }) => {
    const pasted = (call.body as { readonly callback?: string } | undefined)?.callback ?? '';
    const checked = checkCallback(pasted, expectation);
    return checked.kind === 'refused'
      ? new DaemonCallError(400, 'mcp_auth_callback', checked.reason)
      : new Error('unexpected');
  },
});

const root = document.getElementById('root') as HTMLElement;
createRoot(root).render(
  <McpSignInSheet
    component="mobbin"
    machineName="studio-mac"
    flow={mcpFlow({
      component: 'mobbin',
      authorizeUrl: expectation.authorizeUrl,
      issuer: 'ujasntkfphywizsdaapi.supabase.co',
      mode: pasteWay ? 'paste' : 'pwa',
      redirectUri,
      expiresAt: '2099-01-01T00:00:00.000Z',
    })}
    redirectUri="https://ferretry.example.test/oauth/mcp-callback"
    client={client}
    onSignedIn={() => undefined}
    onClose={() => undefined}
    channel={() => undefined}
  />,
);
