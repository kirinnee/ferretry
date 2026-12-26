/**
 * The browser entry for the AI TOOLS section of Settings › Computer tools over FAKE data (no daemon): the REAL `AiToolsSection` with the
 * REAL install card (`InstallHarness`, as Runtimes places it in `logins.missing-tool`) over a fake client. Every name and line is made up.
 *   ?theme=<style>-<mode>   ?case=all-here | two-missing | installing | five-missing | no-card | unreadable
 */
import { createRoot } from 'react-dom/client';
import { InstallHarness } from '../../../../../runtimes/app/features/fleet/runtimes/install-harness.tsx';
import { WithSlotPanels } from '../../../../../../app/src/testing/slot-panels.tsx';
import { RouterProvider } from '../../../../../../app/src/testing/router.tsx';
import { AiToolsSection } from '../../../../app/features/host-tools/ai-tools.tsx';
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';
import { ToolsViewSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
{
  const [style = 'studio', mode = 'light'] = (params.get('theme') ?? 'studio-light').split('-');
  const root = document.documentElement;
  root.dataset.style = style;
  root.dataset.palette = 'geist';
  root.dataset.mode = mode;
  root.dataset.theme = `geist-${mode}`;
}
const scene = params.get('case') ?? 'two-missing';

const ALL = [
  ['claude-code', 'Claude Code'],
  ['codex', 'Codex'],
  ['opencode', 'OpenCode'],
  ['antigravity', 'Google Antigravity'],
  ['copilot', 'GitHub Copilot CLI'],
] as const;
const MISSING: Record<string, readonly string[]> = {
  'all-here': [],
  'two-missing': ['codex', 'opencode'],
  installing: ['codex', 'opencode'],
  'five-missing': ALL.map(([key]) => key),
  'no-card': ['codex', 'opencode'],
  unreadable: [],
  failure: ['codex', 'opencode'],
  'by-hand': ['codex', 'opencode'],
  whole: ['codex', 'opencode'],
};
const missing = new Set(MISSING[scene] ?? []);

const harnesses = ALL.map(([key, label]) =>
  missing.has(key)
    ? { key, label, install: { found: false as const, reason: `${label} is not on this computer.` } }
    : { key, label, install: { found: true as const, version: '1.4.2' } },
);

const scan = {
  machine: 'studio-mac',
  format: 'none',
  tools: ALL.map(([harness, label]) => ({
    harness,
    label,
    installed: !missing.has(harness),
    ...(missing.has(harness)
      ? scene === 'by-hand'
        ? { install: { kind: 'no-package-manager', reason: `There is no release of ${label} for this computer.`, manualCommand: 'see the vendor site' } }
        : { install: { kind: 'runnable', command: `download ${label} 1.4.2 (checked first)`, pinned: true } }
      : {}),
  })),
  harnesses: [],
  runtimes: [],
  updates: [],
  duplicates: [],
  notes: [],
  importing: { available: true },
};
const client = {
  call: async (route: string) => {
    if (route === 'GET /v1/runtimes/setup/scan') return scan;
    if (route === 'GET /v1/runtimes/machine/tools/install/progress')
      return scene === 'installing'
        ? {
            running: true,
            items: [
              { harness: 'codex', how: 'Downloading Codex', stage: 'installing' },
              { harness: 'opencode', how: 'Waiting for Codex', stage: 'waiting' },
            ],
          }
        : scene === 'failure'
          ? {
              running: false,
              items: [{ harness: 'codex', how: 'Downloading Codex', stage: 'failed', sentence: 'The download stopped half way. Try again, or run: get-codex' }],
            }
          : { running: false, items: [] };
    throw new Error(`unexpected ${route}`);
  },
  subscribe: () => () => undefined,
};
const card = {
  plugin: 'runtimes',
  id: 'missing-tool',
  view: (props: Record<string, unknown>) => (
    <InstallHarness
      client={client as never}
      harness={String(props.harness)}
      label={String(props.label)}
      {...(props.quiet === true ? { quiet: true } : {})}
      {...(props.bare === true ? { bare: true } : {})}
      {...(typeof props.onWorking === 'function' ? { onWorking: props.onWorking as never } : {})}
      onChecked={props.onChecked as never}
      onInstalled={here => here && (props.onInstalled as () => void)()}
    />
  ),
};
window.history.pushState({}, '', '/d/studio/settings/onboarding/tools');
const read = async () => {
  if (scene === 'unreadable') throw new Error('no answer');
  return harnesses;
};
const toolsView = ToolsViewSchema.parse({
  platform: 'linux',
  manager: 'apt',
  tools: [
    { id: 'tmux', label: 'tmux', use: 'runs every Claude Code and Codex ferret', need: 'required', state: 'present' },
    {
      id: 'git',
      label: 'git',
      use: 'branches, worktrees and pull requests',
      need: 'recommended',
      state: 'missing',
      get: { command: 'one git install git', from: ['git from this system’s own package source'] },
    },
    {
      id: 'chrome',
      label: 'Google Chrome',
      use: 'browser pages',
      need: 'recommended',
      state: 'missing',
      get: { command: 'one chrome install chrome', from: ['Google Chrome from Google’s own package source'] },
    },
  ],
  prelude: ['exec </dev/null', "echo '@@begin'"],
  end: ["echo '@@end'"],
});
createRoot(document.getElementById('root') as HTMLElement).render(
  <WithSlotPanels slots={scene === 'no-card' ? {} : { 'logins.missing-tool': [card as never] }}>
    <RouterProvider>
      <div className="mx-auto flex w-full max-w-[640px] flex-col gap-6 p-4" data-scene-ready="">
        {scene === 'whole' ? (
          <ToolsList read={async () => toolsView} install={async () => { throw new Error('unused'); }} />
        ) : null}
        <AiToolsSection daemon="studio" read={read as never} />
      </div>
    </RouterProvider>
  </WithSlotPanels>,
);
