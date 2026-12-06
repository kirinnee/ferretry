/**
 * The browser entry for the r11 O2 step page layout over fake data: a page with 3 stacked cards, a `StepDemo` in its
 * body, a row of in-body Buttons and the frame's footer.
 *
 *   ?theme=<family>-<mode>
 *   ?scene=stack   stacked cards + StepDemo (the pages the plugins draw)
 *   ?scene=pinned  the same with a PINNED StepDemo and a long body (Appearance, Voice): on a phone the heading and the demo stay while the body scrolls under them
 *   ?scene=prop    the same page with the old `demo` prop instead of StepDemo
 *   ?scene=none    stacked cards, no demo at all
 *   ?scene=inline  a StepDemo OUTSIDE a frame (renders inline)
 *   ?scene=long    the ending's footer: Back + a long Next label ("Open this machine"), no Later
 *   ?scene=busy&busyMs=N  the stack page whose Next is busy (the footer's busy mark) for N ms after it is pressed (r11-1c C3)
 *   ?scene=covered a step checked behind its page loader (onboarding's cover): the loader sits in the middle of the area (O8-4c)
 *   ?scene=narrow  a single-question page (the narrow 440px column): one text field, Back and Next, a step bar (onboarding O1)
 *   ?scene=short   a list page (600px) with ONE short card and the step bar: it fits, so it is centred (onboarding O1)
 *   ?scene=bar-first|bar-middle|bar-last   the O3 step bar on the first (Connect, no Back), a middle (Passkey: the page's act + one quiet
 *                  action) and the last (Your setup, a list) of a 7-page run: Back and Finish later in the bar, ONE primary in the footer
 *   ?style=<id>&palette=<id>&mode=<light|dark>   the three theme axes instead of ?theme (the style matrix of onboarding O1)
 *   ?scene=pending a FlowPage-shaped page: its slot is `hidden` behind a loading cover until the button is pressed
 */

import { Monitor, PanelLeft, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChoiceCards } from '../../../src/compose/choice-cards.tsx';
import { StepDemo } from '../../../src/compose/step-demo.tsx';
import { StepPageFrame } from '../../../src/compose/step-page-frame.tsx';
import { Loading } from '../../../src/ui/loading.tsx';
import { Button } from '../../../src/ui/primitives.tsx';

const params = new URLSearchParams(window.location.search);
if (params.has('style')) {
  const root = document.documentElement;
  root.setAttribute('data-style', params.get('style') ?? 'studio');
  root.setAttribute('data-palette', params.get('palette') ?? 'studio');
  root.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
} else document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'stack';

const OPTIONS = [
  { id: 'auto', title: 'Auto mode', line: 'Claude asks before anything risky', icon: <PanelLeft size={18} /> },
  { id: 'skip', title: 'Skip permissions', line: 'Runs everything without asking', icon: <Smartphone size={18} /> },
  {
    id: 'plan',
    title: 'Plan only',
    line: 'A much longer line that explains the choice in more words than one line can hold so it must clamp to two',
    icon: <Monitor size={18} />,
  },
] as const;

/** The long body of the pinned scene: ten cards, so the page scrolls under the strip. */
const FILLER: readonly string[] = Array.from(
  { length: 10 },
  (_, index) => `A card of the long body, number ${index + 1}`,
);

const Demo = () => (
  <div
    data-fake-demo=""
    style={{
      alignItems: 'center',
      background: 'var(--accent-soft)',
      display: 'flex',
      height: 300,
      justifyContent: 'center',
      width: '100%',
    }}
  >
    animation
  </div>
);

/** The shape FlowPage draws: a cover while pending, the page's own slot `hidden` until it is ready. */
const Pending = () => {
  const [ready, setReady] = useState(false);
  return (
    <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
      <StepPageFrame
        title="Checking"
        back={{ onClick: () => undefined }}
        next={{ label: 'Make ready', onClick: () => setReady(true) }}
      >
        {ready ? null : <div data-flow-cover="">Checking what this step needs…</div>}
        <div hidden={!ready} data-flow-slot="">
          <StepDemo>
            <Demo />
          </StepDemo>
          <p>page body</p>
        </div>
      </StepPageFrame>
    </div>
  );
};

/** The shape onboarding draws while a step is checked (O8-4c): the page loader inside the plugin's page and cover boxes, in the frame's body. */
const Covered = () => (
  <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
    <StepPageFrame
      title="Checking"
      line="Ferretry is looking at this machine."
      back={{ onClick: () => undefined }}
      next={{ label: 'Next', busy: true, onClick: () => undefined }}
    >
      <div data-flow-page="">
        <div data-flow-cover="">
          <Loading kind="page" label="Checking what this step needs…" />
        </div>
      </div>
    </StepPageFrame>
  </div>
);

const BAR = {
  segments: [
    { id: 'a', label: 'Connect' },
    { id: 'b', label: 'AI tools' },
    { id: 'c', label: 'Sign in' },
  ],
  current: 'b',
  step: 2,
  of: 3,
  pages: true,
} as const;

/** The run the O3 bar scenes walk: seven pages, each named, the way the setup flow reads its own. */
const RUN = [
  { id: 'connect', label: 'Connect' },
  { id: 'tools', label: 'AI tools' },
  { id: 'signin', label: 'Sign in' },
  { id: 'passkey', label: 'Passkey' },
  { id: 'look', label: 'Look' },
  { id: 'voice', label: 'Voice' },
  { id: 'setup', label: 'Your setup' },
] as const;

/** The step bar scenes (onboarding O3): the first page, a middle one and the last, as the flow draws them. */
const BarScene = ({ at }: { readonly at: 'first' | 'middle' | 'last' }) => {
  const index = at === 'first' ? 0 : at === 'middle' ? 3 : RUN.length - 1;
  const here = RUN[index];
  const next = RUN[index + 1];
  const progress = {
    segments: RUN,
    current: here?.id ?? 'connect',
    step: index + 1,
    of: RUN.length,
    pages: true,
    ...(next === undefined ? {} : { nextLabel: next.label }),
  } as const;
  const noop = (): void => undefined;
  return (
    <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
      {at === 'first' ? (
        <StepPageFrame
          title="Connect to your machine"
          line="Paste the link from your computer."
          narrow
          progress={progress}
          later={{ onClick: noop }}
          next={{ label: 'Continue', disabled: false, onClick: noop }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span>Link</span>
            <input className="kt-input" data-field="" placeholder="https://" />
          </label>
        </StepPageFrame>
      ) : at === 'middle' ? (
        <StepPageFrame
          title="Add a passkey"
          line="Confirm changes on this machine with your fingerprint, face or device PIN."
          narrow
          progress={progress}
          back={{ onClick: noop }}
          later={{ onClick: noop }}
          quiet={{ label: 'Not now', onClick: noop }}
          next={{ label: 'Add a passkey', onClick: noop }}
        >
          <p style={{ margin: 0 }}>You can add one later in Settings › Security while the window is open.</p>
        </StepPageFrame>
      ) : (
        <StepPageFrame
          title="Your setup"
          line="Bring over what you already use."
          progress={progress}
          back={{ onClick: noop }}
          later={{ onClick: noop }}
          next={{ label: 'Bring it over', onClick: noop }}
        >
          <ChoiceCards label="Bring" layout="stack" options={OPTIONS.slice(0, 2)} value="auto" onChange={noop} />
        </StepPageFrame>
      )}
    </div>
  );
};

/** A single-question page: the narrow column, one field. */
const Narrow = () => (
  <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
    <StepPageFrame
      title="Name this ferret"
      line="You can change it later."
      narrow
      progress={BAR}
      back={{ onClick: () => undefined }}
      next={{ label: 'Continue', onClick: () => undefined }}
    >
      <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span>Name</span>
        <input className="kt-input" data-field="" defaultValue="" placeholder="A short name" />
      </label>
    </StepPageFrame>
  </div>
);

/** A list page that fits: one card. */
const Short = () => (
  <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
    <StepPageFrame
      title="Which AI tools?"
      line="Pick the ones you use."
      progress={BAR}
      back={{ onClick: () => undefined }}
      later={{ onClick: () => undefined }}
      next={{ label: 'Next', onClick: () => undefined }}
    >
      <ChoiceCards label="Tools" layout="stack" options={OPTIONS.slice(0, 1)} value="auto" onChange={() => undefined} />
    </StepPageFrame>
  </div>
);

const Page = () => {
  const [value, setValue] = useState<string | null>('auto');
  const [busy, setBusy] = useState(false);
  // ?note=1: the footer's note line appears when Next is pressed (a held Next, a failed save).
  const [noted, setNoted] = useState(false);
  const pressNext = (): void => {
    if (params.get('note') === '1') setNoted(true);
    if (scene !== 'busy') return;
    setBusy(true);
    window.setTimeout(() => setBusy(false), Number(params.get('busyMs') ?? 0));
  };
  return (
    <div style={{ height: '100vh', overflow: 'auto' }} data-scroller="">
      <StepPageFrame
        title="How should Claude Code run?"
        line="You can change this later in Settings."
        {...(scene === 'prop' ? { demo: <Demo /> } : {})}
        back={{ onClick: () => undefined }}
        {...(scene === 'long' ? {} : { later: { onClick: () => undefined } })}
        next={{ label: scene === 'long' ? 'Open this machine' : 'Next', busy, onClick: pressNext }}
        {...(noted ? { note: <p data-footer-note="">Sign in to continue, or press Later.</p> } : {})}
      >
        <ChoiceCards label="Permission mode" layout="stack" options={OPTIONS} value={value} onChange={setValue} />
        {scene === 'stack' || scene === 'busy' || scene === 'pinned' ? (
          <StepDemo pinned={scene === 'pinned'}>
            <Demo />
          </StepDemo>
        ) : null}
        {scene === 'pinned'
          ? FILLER.map(label => (
              <div
                data-filler=""
                key={label}
                style={{ border: '1px solid var(--border)', borderRadius: 8, marginTop: 12, padding: 24 }}
              >
                {label}
              </div>
            ))
          : null}
        <div data-in-body-buttons="" style={{ display: 'flex', marginTop: 16 }}>
          <Button>Check</Button>
          <Button variant="primary">Go</Button>
        </div>
      </StepPageFrame>
    </div>
  );
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    scene === 'inline' ? (
      <div data-outside="">
        <StepDemo>
          <Demo />
        </StepDemo>
      </div>
    ) : scene === 'pending' ? (
      <Pending />
    ) : scene === 'covered' ? (
      <Covered />
    ) : scene === 'narrow' ? (
      <Narrow />
    ) : scene === 'short' ? (
      <Short />
    ) : scene === 'bar-first' ? (
      <BarScene at="first" />
    ) : scene === 'bar-middle' ? (
      <BarScene at="middle" />
    ) : scene === 'bar-last' ? (
      <BarScene at="last" />
    ) : (
      <Page />
    ),
  );
