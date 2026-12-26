/**
 * Throwaway scene (never committed to the PR): the REAL install card (`InstallHarness`) over a made-up daemon.
 *   ?theme=studio-light|studio-dark   ?case=list|before|while|failed|unread|done
 */
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { InstallHarness } from '../../../../app/features/fleet/runtimes/install-harness.tsx';
import type { RuntimesClient } from '../../../../app/lib/client.ts';
import { scanOf } from '../../../unit/app/features/import-wizard/scans.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('case') ?? 'before';

const TOOLS = [
  { harness: 'antigravity', label: 'Google Antigravity', size: '120 MB' },
  { harness: 'kiro', label: 'Kiro', size: '95 MB' },
  { harness: 'opencode', label: 'OpenCode', size: '40 MB' },
  { harness: 'copilot', label: 'GitHub Copilot', size: '30 MB' },
  { harness: 'dsh', label: 'dsh', size: '12 MB' },
];
const runnable = (tool: (typeof TOOLS)[number]) => ({
  kind: 'runnable',
  command: `download ${tool.label} 1.2.3 (about ${tool.size}, checked first)`,
  pinned: true,
});

let installed = false;
let pressed = false;
const scan = () =>
  scene === 'unread'
    ? undefined
    : {
        ...scanOf({ claude: 'absent', codex: 'absent' }),
        tools: TOOLS.map(tool =>
          installed && tool.harness === 'antigravity'
            ? { harness: tool.harness, label: tool.label, installed: true }
            : { harness: tool.harness, label: tool.label, installed: false, install: runnable(tool) },
        ),
      };
const never = new Promise<unknown>(() => undefined);
const client = {
  call: async (route: string): Promise<unknown> => {
    if (route === 'GET /v1/runtimes/setup/scan') {
      const answer = scan();
      if (answer === undefined) throw new Error('The machine did not answer in time.');
      return answer;
    }
    if (route === 'GET /v1/runtimes/machine/tools/install/progress')
      return pressed && scene === 'while'
        ? { running: true, items: [{ harness: 'antigravity', how: 'Downloads Google Antigravity', stage: 'installing' }] }
        : { running: false, items: [] };
    if (route === 'POST /v1/runtimes/machine/tools/install') {
      pressed = true;
      if (scene === 'while') return never;
      if (scene === 'failed')
        return {
          outcomes: [
            {
              harness: 'antigravity',
              outcome: 'failed',
              cause: 'timed-out',
              reason: 'The download stopped half way, so nothing was changed.',
              manualCommand: 'get-antigravity --version 1.2.3',
              output: [],
            },
          ],
        };
      installed = true;
      return { outcomes: [{ harness: 'antigravity', outcome: 'installed', command: 'x', output: [] }] };
    }
    throw new Error(`no route ${route}`);
  },
} as unknown as RuntimesClient;

function Scene() {
  const [here, setHere] = useState(false);
  const shown = scene === 'list' ? TOOLS : TOOLS.slice(0, 1);
  return (
    <main className="flex min-w-0 flex-col gap-3 p-4" data-scene-main="">
      <h1 className="m-0 text-lg">{scene === 'list' ? 'Add a login' : 'Google Antigravity'}</h1>
      {shown.map(tool => (
        <div key={tool.harness} className="flex min-w-0 flex-col gap-2" data-scene-tool={tool.harness}>
          {scene === 'list' ? <p className="m-0 text-row font-semibold">{tool.label}</p> : null}
          <InstallHarness
            client={client}
            harness={tool.harness}
            label={tool.label}
            quiet={scene === 'list'}
            progressMs={300}
            onInstalled={value => setHere(value)}
          />
        </div>
      ))}
      {here ? (
        <p className="kt-panel m-0 p-panel text-cell" data-scene-signin="">
          Google Antigravity is here. Sign in with Google to continue.
        </p>
      ) : null}
    </main>
  );
}
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <Scene />
    </div>,
  );
