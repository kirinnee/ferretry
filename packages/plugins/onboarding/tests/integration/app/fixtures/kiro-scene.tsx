/** Throwaway: the REAL setup page and the REAL Add login page with the REAL Kiro card, over made-up answers. ?surface=setup|login &case= &theme= */
import { createRoot } from 'react-dom/client';
import { LivingBackground } from '@ferretry/app/ui';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { WithSlotPanels } from '../../../../../../app/src/testing/slot-panels.tsx';
import { RouterProvider } from '../../../../../../app/src/testing/router.tsx';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import { createSignInPanel } from '../../../../app/features/sign-in/sign-in-panel.tsx';
import { KiroSignInPanel } from '../../../../../kiro/app/features/sign-in-panel.tsx';
import { AddLoginPanel } from '../../../../../logins/app/features/add-login-panel.tsx';
import { REAL_PROVIDER_PRESET_CATALOG } from '../../../../../logins/contract/testing/index.ts';
import { scripted } from '../../../../../logins/tests/unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
document.documentElement.dataset.style = 'paint';
const name = params.get('case') ?? 'signed-out';
const code = 'ABCD-EFGH';
const exp = new Date(Date.now() + 540_000).toISOString();
const wait = (way: string, url: string) => ({ state: 'awaiting-approval', with: way, expiresAt: exp, verificationUrl: url, userCode: code });
const FLOWS: Record<string, unknown> = {
  waiting: wait('google', `https://app.kiro.dev/account/device?user_code=${code}&login_provider=google`),
  aws: wait('builder-id', `https://view.awsapps.com/start/#/device?user_code=${code}`),
  'signed-in': { state: 'signed-in' },
  'after-end': { state: 'not-in-use', why: 'after-the-end' },
  elsewhere: { state: 'elsewhere', expiresAt: exp },
  failed: { state: 'failed', reason: 'Kiro’s sign-in did not start here', remedy: 'Sign in at a terminal on this computer', terminal: true },
};
const yes = ['signed-in', 'after-end', 'already'].includes(name);
const spends = ['waiting', 'aws', 'signed-in', 'elsewhere'].includes(name) ? 'this-computer' : 'key';
const program = '/home/you/.ferretry/state/kiro/downloads/3.11.1/kirocli/bin/kiro-cli';
const view = { flow: FLOWS[name] ?? { state: 'idle' }, spends } as never;
const api = {
  read: async () => view,
  look: async () => ({ signedIn: yes ? 'yes' : 'no', program }) as never,
  start: async () => view, cancel: async () => view, use: async () => view, runtime: async () => 'kiro',
};
const slots = {
  settings: [
    { plugin: 'kiro', id: 'sign-in', view: (given: Readonly<Record<string, unknown>>) => <KiroSignInPanel api={api} onUseKey={given['onUseKey'] as () => void} onSignedIn={() => undefined} /> },
  ],
};
const noop = () => undefined;
const agents = [
  { key: 'claude-code', label: 'Claude Code', install: { found: true, version: '2.1.0' } },
  { key: 'kiro', label: 'Kiro', install: { found: true, version: '3.11.1' }, accepts: ['api-key'], ownSignIn: true, ...(spends === 'this-computer' ? { signIn: 'machine', signedIn: yes ? 'yes' : 'no' } : {}) },
];
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/onboarding') return { steps: [], complete: false, setUp: false, harnesses: agents };
    if (route === 'GET /v1/logins') return { format: 1, machine: 'fixture', logins: [] };
    if (route === 'GET /v1/grants') return { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] };
    throw new Error(`made-up client has no ${route}`);
  },
  subscribe: () => noop,
} as never;
noteClientDaemon(client, 'fy_daemon_a');
const Setup = createSignInPanel(client);
const step = { key: 'onboarding.sign-in', plugin: 'onboarding', id: 'sign-in', title: 'Sign in', phase: 'daemon', order: 30, appliesTo: [{ daemon: 'fy_daemon_a', name: 'studio-box' }], onlyOn: [], stepHost: true, state: 'pending' } as never;
const progress = { segments: [{ id: 'onboarding', label: 'This machine' }, { id: 'device', label: 'This device' }], current: 'onboarding', step: 3, of: 5, pages: true } as never;
const segment = () => ({ agentsOn: 'kiro' });
const setup = (
  <div className="fy-sf-root">
    <LivingBackground />
    <FlowPage step={step} daemon="fy_daemon_a" progress={progress} direction="forward" canBack segment={segment} remember={noop} onDone={noop} onSkip={noop} onNotNeeded={noop} onNext={noop} onBack={noop} onLater={noop} silenceMs={600_000} render={host => <Setup {...({ step: host } as never)} />} />
  </div>
);
const logins = scripted({
  'GET /v1/logins/presets': { presets: REAL_PROVIDER_PRESET_CATALOG.presets, tools: [{ key: 'claude-code', label: 'Claude Code' }, { key: 'codex', label: 'Codex' }, { key: 'kiro', label: 'Kiro', ownSignIn: true, accepts: ['api-key'] }] },
  'GET /v1/logins': { format: 1, machine: 'fixture', logins: [] },
  'GET /v1/grants': { capabilities: [{ capability: 'fleet', use: true, configure: true, configureRefusal: 'granted' }] },
});
const login = <div style={{ padding: 16, maxWidth: 860 }}><AddLoginPanel client={logins} /></div>;
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithSlotPanels slots={slots as never}><RouterProvider>{params.get('surface') === 'login' ? login : setup}</RouterProvider></WithSlotPanels>,
);
