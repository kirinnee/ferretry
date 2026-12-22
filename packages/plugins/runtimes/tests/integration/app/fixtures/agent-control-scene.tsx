/**
 * The browser entry for Settings › Agents › "What agents may control": the REAL `AgentsTab` over one FAKE machine
 * (made-up name studio-mac), answering from memory. No daemon, no network.
 *
 *   ?state=nothing   nothing waits
 *   ?state=waits     a ferret's `ferretrySettings: true` waits (the switch is off in effect)
 *   ?state=held      like waits; a click on Page scripts then Save comes back HELD
 *   ?state=replaced  like waits; "Keep it off" comes back with what it replaced
 *   ?state=problem   limits.yaml has a problem; a save of Terminals comes back with `problem: true`
 *   ?theme=<family>-<mode>
 */
import { createRoot } from 'react-dom/client';
import { AgentsTab } from '../../../../app/features/fleet/machine/agents-tab.tsx';
import { machine, READS, scripted, stagedFrom } from '../../../unit/app/features/fleet/account-support.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const state = params.get('state') ?? 'nothing';

const WAITING_SENTENCE = 'agents may now control Ferretry settings';
const waits = state !== 'nothing' && state !== 'problem';
const ON = { terminals: true, browsers: true, files: true, ferretrySettings: false, pageScripts: false };
const answer = (over: Record<string, unknown>) => ({
  outcome: 'applied',
  etag: 'e-saved',
  agentControl: ON,
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});

const client = scripted({
  ...READS(),
  'GET /v1/runtimes/machine': machine(),
  'GET /v1/config/file': (call: { readonly query: Readonly<Record<string, string>> | undefined }) => {
    const path = call.query?.['path'] ?? '';
    if (path === 'limits.yaml')
      return {
        path,
        exists: true,
        text: waits ? 'agentControl:\n  ferretrySettings: true\n' : state === 'problem' ? 'enabled: [oops\n' : '',
        etag: 'e-limits',
        state: waits ? 'pending' : state === 'problem' ? 'invalid' : 'ok',
      };
    return { path, exists: false, text: '', etag: `e-${path}` };
  },
  'GET /v1/config/status': { files: [] },
  'PATCH /v1/ferrets/agent-control': (call: { readonly body?: unknown }) => {
    const body = (call.body ?? {}) as Record<string, boolean>;
    if (state === 'held')
      return answer({ outcome: 'pending', waiting: [WAITING_SENTENCE, 'agents may now run page scripts'] });
    if (state === 'replaced') return answer({ replaced: [WAITING_SENTENCE] });
    if (state === 'problem') return answer({ agentControl: { ...ON, ...body }, problem: true });
    return answer({ agentControl: { ...ON, ...body } });
  },
  'POST /v1/runtimes/proposals': stagedFrom,
});

const root = document.getElementById('root') as HTMLElement;
root.className = 'mx-auto max-w-[760px] p-4';
createRoot(root).render(
  <AgentsTab
    client={client}
    machineName="studio-mac"
    machine={machine()}
    online
    checking={false}
    onRetry={() => undefined}
    onRefresh={() => undefined}
  />,
);
