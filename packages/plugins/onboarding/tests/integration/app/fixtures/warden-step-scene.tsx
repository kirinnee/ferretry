/**
 * The browser entry for the WARDEN's first-run page over FAKE data (no daemon, no network, a made-up key only): the REAL
 * `FlowPage` frame with the REAL `WardenStepPage` in it.
 *
 *   ?case=rules      the free card picked (the opening state on a new machine)
 *   ?case=jev        Jev picked, no key yet: the key row and Skip
 *   ?case=jev-saved  Jev picked, a key is saved
 *   ?case=llm        the LLM card picked: key row, account, small model suggested, daily limit, the held line
 *   ?case=llm-none   the LLM card picked on a machine with no account that can run: no suggestion, Skip only
 *   ?case=offer      the one quiet offer a machine set up before is shown (no setup frame)
 *   ?theme=<family>-<mode>
 */
import { LivingBackground } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PickerAccount } from '../../../../../warden/app/lib/account-picker.ts';
import {
  WardenStepPage,
  type WardenStepDeps,
} from '../../../../../warden/app/features/onboarding/warden-step-page.tsx';
import { fakeWardenClient } from '../../../../../warden/tests/support/app/clients.ts';
import { wardenConfig } from '../../../../../warden/tests/support/app/warden.ts';
import { FlowPage } from '../../../../app/features/setup-flow/page-frame.tsx';
import type { FlowStep } from '../../../../app/lib/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('case') ?? 'rules';

const STEP: FlowStep = {
  key: 'warden.warden',
  plugin: 'warden',
  id: 'warden',
  title: 'Let the Warden watch your ferrets?',
  phase: 'daemon',
  order: 60,
  appliesTo: [{ daemon: 'fy_daemon_a', name: 'studio-box' }],
  onlyOn: [],
  stepHost: true,
  state: 'pending',
};
const PROGRESS = {
  segments: [
    { id: 'onboarding', label: 'This machine' },
    { id: 'warden', label: 'Warden' },
    { id: 'device', label: 'This device' },
  ],
  current: 'warden',
  step: 2,
  of: 3,
  pages: true as const,
};

const MODELS = [
  { id: 'larch-large', label: 'Larch Large', available: true, tier: 'best' as const },
  { id: 'larch-mid', label: 'Larch Mid', available: true, tier: 'balanced' as const },
  { id: 'larch-small', label: 'Larch Small', available: true, tier: 'fast' as const },
];
const ACCOUNT = (id: string, name: string): PickerAccount => ({
  id,
  wrapper: id,
  displayName: name,
  toolName: 'Made-up Code',
  kind: 'made-up',
  credentialId: `${id}-login`,
  defaultModel: 'larch-large',
  models: MODELS,
  available: true,
  unavailableReason: null,
});

const keyed = scene === 'jev-saved';
const noAccount = scene === 'llm-none';
const picked =
  scene === 'jev' || scene === 'jev-saved' ? 'jev' : scene === 'llm' || scene === 'llm-none' ? 'llm' : 'rules';

const noop = (): void => undefined;
const deps: WardenStepDeps = {
  client: fakeWardenClient({
    config: async () => ({
      config: wardenConfig({ accounts: [], layers: { jev: picked !== 'rules', llm: picked === 'llm' } }),
      accounts: [],
      warnings: [],
      jevKey: 'named',
    }),
  }),
  readFile: async () => ({ exists: scene === 'offer' }),
  readKey: async () => (keyed ? 'set' : 'missing'),
  putKey: async () => undefined,
  keyUrl: 'https://keys.example.test/jev',
  readAccounts: async () => (noAccount ? [] : [ACCOUNT('larch-work', 'Work'), ACCOUNT('larch-home', 'Home')]),
  readAnswer: async () => 'none',
  writeAnswer: async () => undefined,
};

const common = {
  step: STEP,
  daemon: 'fy_daemon_a',
  progress: PROGRESS,
  direction: 'forward' as const,
  canBack: true,
  segment: () => ({}),
  remember: noop,
  onDone: noop,
  onSkip: noop,
  onNotNeeded: noop,
  onNext: noop,
  onBack: noop,
  onLater: noop,
};

function Scene(): ReactNode {
  if (scene === 'offer')
    return (
      <div className="fy-sf-slot" style={{ padding: 16, maxWidth: 720, margin: '0 auto' }} data-offer-frame="">
        <h2 style={{ margin: '0 0 12px' }}>Want the Warden to work harder?</h2>
        <WardenStepPage deps={deps} offer={{ onClose: noop }} />
      </div>
    );
  return (
    <FlowPage {...common} silenceMs={600_000} render={(host: StepHost) => <WardenStepPage deps={deps} step={host} />} />
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
