/**
 * The browser entry for "Bring your setup over?": the REAL page (`YourSetup`) inside the app's own `StepPageFrame` over a fixed
 * fake machine (made-up names, no network).
 *
 *   ?scene=one|two     one tool with things to bring, or both Claude Code and Codex
 *   ?style=<id>&palette=<id>&mode=<light|dark>   the three theme axes (the style matrix)
 */
import { StepPageFrame } from '@ferretry/app';
import type { StepHost } from '@ferretry/kernel/contract';
import { createRoot } from 'react-dom/client';
import { YourSetup } from '../../../../app/features/import-kit/your-setup-page.tsx';
import { CLAUDE_FULL, CODEX_FULL, scanOf, UPDATE_OK } from '../../../unit/app/features/import-wizard/scans.ts';
import { type Call, machine, scripted, stagedFrom } from '../../../unit/app/features/fleet/account-support.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.setAttribute('data-style', params.get('style') ?? 'studio');
html.setAttribute('data-palette', params.get('palette') ?? 'studio');
html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
const two = params.get('scene') === 'two';

const client = scripted({
  'GET /v1/runtimes/setup/scan': scanOf({
    claude: CLAUDE_FULL,
    ...(two ? { codex: CODEX_FULL } : { codex: 'absent' }),
  }),
  'GET /v1/claude-code/update': UPDATE_OK('2.1.0'),
  'GET /v1/codex/update': UPDATE_OK('0.9.0'),
  'GET /v1/runtimes/machine': machine(),
  'POST /v1/runtimes/proposals': (call: Call) => stagedFrom(call),
}) as never;

const step = {
  phase: 'daemon',
  appliesTo: [],
  segment: {},
  remember: () => undefined,
  ready: () => {
    document.documentElement.setAttribute('data-your-setup-ready', '');
  },
  skip: () => undefined,
  notNeeded: () => undefined,
  commit: () => undefined,
  done: () => undefined,
  busy: () => undefined,
  next: () => undefined,
  back: () => undefined,
} as StepHost;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
    <StepPageFrame
      title="Bring your setup over?"
      back={{ onClick: () => undefined }}
      later={{ onClick: () => undefined }}
      next={{ label: 'Next', onClick: () => undefined }}
      progress={{
        segments: [
          { id: 'tools', label: 'AI tools' },
          { id: 'setup', label: 'Your setup' },
          { id: 'device', label: 'This device' },
        ],
        current: 'setup',
        step: 2,
        of: 4,
      }}
    >
      <YourSetup client={client} machineName="studio-mac" hasSetup={false} step={step} reaches={[]} />
    </StepPageFrame>
  </div>,
);

document.head.append(Object.assign(document.createElement('style'), { textContent: '*:focus-visible{outline:none!important;box-shadow:none!important}' }));
