/**
 * THE NIX STEP over a made-up computer, from the REAL parts (Express's `ExpressFlow` on its password place, and the Custom `ToolsList`
 * in the step frame). Made-up names, folders and a made-up password field only; nothing is installed.
 *   ?theme=watercolour-light|watercolour-dark
 *   ?case=express       Express: the Nix page, one password, "Then it installs tmux, git and Chrome."
 *   ?case=express-free  Express where sudo asks nothing: no field, the press is still its own
 *   ?case=custom        Custom, first run: the Nix page in the step frame
 *   ?case=custom-there  Custom where Nix is there already: the done row with its folder, and "Where it goes"
 *   ?case=custom-fits   Custom on a computer where Nix does not fit: one plain sentence, the ordinary press
 */
import { StepPageFrame } from '@ferretry/app';
import { LivingBackground } from '@ferretry/app/ui';
import { RouterProvider } from '@ferretry/app/testing/router';
import type { StepAct, StepHost, StepWords } from '@ferretry/kernel/contract';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type ToolsView, ToolsViewSchema } from '../../../../contract/index.ts';
import '../../../../app/features/setup-flow/flow.css';
import { ExpressFlow } from '../../../../app/features/express/express-flow.tsx';
import { ToolsList } from '../../../../app/features/host-tools/tools-list.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'express';
const noop = (): void => undefined;

const FOLDER = { nix: '/nix', programs: '/home/anna/.local/share/ferretry/nix/0954f7ee2f6b/profile' };
const look = (more: object = {}) => ({
  there: false,
  ours: false,
  fits: true,
  prelude: ['a line as root'],
  end: [],
  install: { version: '2.36.1', sizeMb: 400 },
  way: 'nix',
  folder: FOLDER,
  ...more,
});
const row = (id: string, label: string, need: 'required' | 'recommended', use: string, root = true) => ({
  id,
  label,
  use,
  need,
  state: 'missing',
  from: { nix: 'nix', system: 'apt' },
  get: { command: `one ${id} install ${id}`, from: [`${id} from apt`] },
  nixGet: { command: `one ${id} nix`, from: [`${id} from Nix`], root },
  hand: `sudo apt-get install -y ${id}`,
});
const TOOLS = [
  row('tmux', 'tmux', 'required', 'needed to start ferrets'),
  row('git', 'git', 'recommended', 'branches and commits'),
  { ...row('chrome', 'Google Chrome', 'recommended', 'browser pages'), from: { nix: 'google', system: 'google' } },
];
const base = (more: object): ToolsView =>
  ToolsViewSchema.parse({
    platform: 'linux',
    manager: 'apt',
    handFirst: 'sudo apt-get update',
    tools: TOOLS,
    prelude: [],
    end: [],
    ...more,
  });
const ASKS = { password: { computer: 'studio', user: 'anna' } };

function viewOf(): ToolsView {
  switch (scene) {
    case 'express-free':
      return base({ nix: look() });
    case 'custom':
      return base({ nix: look(), ...ASKS });
    case 'custom-there':
      return base({
        nix: look({ there: true, prelude: [], version: '2.30.0' }),
        tools: TOOLS.map(item => ({ ...item, nixGet: { ...item.nixGet, root: item.id === 'chrome' } })),
      });
    case 'custom-fits':
      return base({
        nix: look({ fits: false, way: 'system', reason: 'Nix needs systemd, which this computer does not run.' }),
        ...ASKS,
      });
    default:
      return base({ nix: look(), ...ASKS });
  }
}

function ExpressScene(): ReactNode {
  const machine = useMemo(() => {
    sessionStorage.setItem('fy:onboarding:express:', JSON.stringify({ at: 'ask' }));
    const view = viewOf();
    // Only the tools are read on this page; every other answer is empty.
    return {
      call: async (route: string): Promise<unknown> => (route === 'GET /v1/onboarding/tools' ? view : []),
      subscribe: () => () => undefined,
    };
  }, []);
  return (
    <RouterProvider>
      <ExpressFlow client={machine as never} machine="Studio" onAdvanced={noop} onSkip={noop} onDone={noop} />
    </RouterProvider>
  );
}

function CustomScene(): ReactNode {
  const [words, setWords] = useState<StepWords | null>(null);
  const [act, setAct] = useState<StepAct | null>(null);
  const host = useMemo<StepHost>(
    () => ({
      phase: 'client',
      appliesTo: [{ daemon: 'd', name: 'Studio' }],
      segment: {},
      remember: noop,
      ready: noop,
      skip: noop,
      notNeeded: noop,
      done: noop,
      busy: noop,
      commit: noop,
      holdNext: noop,
      act: setAct,
      say: setWords,
      next: noop,
      back: noop,
    }),
    [],
  );
  const view = useMemo(viewOf, []);
  // The same functions on every render, as the page's own host gives them: new ones would start its effects again and again.
  const read = useCallback(async () => view, [view]);
  const install = useCallback(async () => ({ id: 'j', state: 'running' as const, tools: [] }), []);
  return (
    <StepPageFrame
      title={words?.title ?? 'Tools'}
      {...(words?.line === undefined ? {} : { line: words.line })}
      page="tools"
      pose={words?.pose ?? 'think'}
      progress={{
        segments: ['This machine', 'Tools', 'This device'].map(id => ({ id, label: id })),
        current: 'Tools',
        step: 2,
        of: 3,
        pages: true,
      }}
      back={{ onClick: noop }}
      next={{ label: act?.label ?? 'Next', disabled: act?.disabled ?? true, onClick: act?.onClick ?? noop }}
    >
      <ToolsList step={host} read={read} install={install} />
    </StepPageFrame>
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      {scene.startsWith('express') ? <ExpressScene /> : <CustomScene />}
    </div>,
  );
