/**
 * The browser entry for the LAST PAGE ("You're set up") over FAKE data: the real `EndPage` in the real `StepPageFrame`,
 * no daemon, no network. Every name below is made up. The two screens the start buttons go to are given by a fake
 * address table, so the "Start with" section is drawn as it is in the shell.
 *
 *   ?theme=<family>-<mode>
 *   ?case=later|clean|device|bare|defaults
 *            later = some of everything set up, one segment set up in part (Claude Code: one page left), three skipped
 *            on the machine and one on this device; clean = all set up, nothing skipped;
 *            device = only this device's own pages; bare = no start button (both screens' plugins paused)
 *            defaults = the closing page of the fewer-pages setup (O6a): the steps nobody was asked are listed as "Set for
 *            you" (Permissions first) with a Change link each, one default left for later, and the GitHub offer card
 *   fresh = a NEW device on a set-up machine (this device walked nothing): the summary is built by the real `summaryOf` from what
 *            the machine recorded: Claude Code and Codex were not needed (already installed, recorded `skipped`)
 *   fresh-no-codex = the same, but Codex was left for later on the machine
 *   &opens=1   project setup registered a project (C59 O8-13): the way on is "Open Atlas" (a project), not the machine
 *   &picture=none   Access places no panel in `onboarding.end` (it is off): the page has no picture column
 *
 * The picture is a STAND-IN with the real ferret's box (240 x 190, `.fy-ferret`): Onboarding imports nothing of Access, so
 * the REAL ferret on this page is proved by Access's own test (`end-mascot-panel.test.tsx`, `mascot-offer.visual.test.ts`).
 */
import { ScreenHrefProvider } from '@ferretry/app';
import { LivingBackground } from '@ferretry/app/ui';
import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { EMPTY_LEDGER, flattenFlow } from '../../../../app/lib/index.ts';
import { summaryOf } from '../../../../app/features/setup-flow/flow-model.ts';
import '../../../../app/features/setup-flow/flow.css';
import { EndPage } from '../../../../app/features/setup-flow/end-page.tsx';
import type { RuntimesRead } from '../../../../app/features/setup-flow/runtimes-made.ts';
import type { SummaryStep } from '../../../../app/views/steps-screen.tsx';

const params = new URLSearchParams(window.location.search);
// `?style=<id>&palette=<id>&mode=<light|dark>` is the three theme axes (the matrix); `?theme=<family>-<mode>` is the short form.
const html = document.documentElement;
if (params.has('style')) {
  html.setAttribute('data-style', params.get('style') ?? 'studio');
  html.setAttribute('data-palette', params.get('palette') ?? 'studio');
  html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
} else html.dataset.theme = params.get('theme') ?? 'studio-light';
if (params.get('motion') === 'reduced') html.dataset.motion = 'reduced';
const scene = params.get('case') ?? 'later';
const readParam = params.get('read') as RuntimesRead | null;

const machine = (plugin: string, group: string, state: SummaryStep['state'], id = plugin): SummaryStep => ({
  plugin,
  group,
  id,
  title: group,
  state,
});
const device = (id: string, title: string, state: SummaryStep['state']): SummaryStep => ({
  plugin: 'access',
  group: 'This device',
  id,
  title,
  state,
  phase: 'client',
});

const STEPS: Record<string, readonly SummaryStep[]> = {
  later: [
    machine('onboarding', 'Machine', 'done'),
    machine('runtimes', 'Runtimes', 'done'),
    machine('logins', 'Logins', 'found'),
    machine('claude-code', 'Claude Code', 'done'),
    machine('claude-code', 'Claude Code', 'later', 'permission'),
    machine('voice', 'Voice', 'later'),
    machine('warden', 'Warden', 'skipped'),
    machine('lessons', 'Lessons', 'later'),
    device('passkey', 'Passkey', 'done'),
    device('layout', 'Layout', 'later'),
  ],
  // The owner's QA walk (S-54): a long checklist with two harnesses partly set up, so the page is taller than 900px.
  long: [
    machine('onboarding', 'Machine', 'done'),
    machine('runtimes', 'Runtimes', 'done'),
    machine('claude-code', 'Claude Code', 'done'),
    machine('claude-code', 'Claude Code', 'later', 'permission'),
    machine('codex', 'Codex', 'done'),
    machine('codex', 'Codex', 'later', 'permission'),
    machine('warden', 'Warden', 'done'),
    machine('lessons', 'Lessons', 'done'),
    device('appearance', 'Appearance', 'done'),
    device('layout', 'Layout', 'done'),
    device('voice', 'Voice', 'done'),
    device('speedups', 'Speed-ups', 'done'),
    device('projects', 'Your first ferret', 'done'),
    device('github', 'Connect GitHub', 'later'),
  ],
  clean: [
    machine('onboarding', 'Machine', 'done'),
    machine('runtimes', 'Runtimes', 'done'),
    machine('logins', 'Logins', 'found'),
  ],
  // A Codex whose sign-in was left for later: the machine has no runtime, so Runtimes is left for later too (it is not ticked).
  norun: [
    machine('onboarding', 'Machine', 'done'),
    machine('runtimes', 'Runtimes', 'later'),
    machine('codex', 'Codex', 'done'),
    machine('lessons', 'Lessons', 'done'),
    device('appearance', 'Appearance', 'done'),
    device('layout', 'Layout', 'done'),
  ],
  // The runtime check is out (the real flow turns Runtimes pending until it answers) or failed (the summary is then as the pages left it).
  checking: [machine('onboarding', 'Machine', 'done'), machine('runtimes', 'Runtimes', 'pending')],
  unread: [machine('onboarding', 'Machine', 'done'), machine('runtimes', 'Runtimes', 'done')],
  device: [device('passkey', 'Passkey', 'done')],
  bare: [machine('runtimes', 'Runtimes', 'done'), machine('voice', 'Voice', 'later')],
};

const asked = (plugin: string, id: string, state: SummaryStep['state'], phase?: 'client'): SummaryStep => ({
  plugin,
  id,
  group: plugin,
  title: id,
  state,
  asked: false,
  ...(phase === undefined ? {} : { phase }),
});
STEPS.defaults = [
  machine('runtimes', 'Runtimes', 'done'),
  machine('claude-code', 'Claude Code', 'done'),
  device('passkey', 'Passkey', 'done'),
  asked('warden', 'warden', 'done'),
  asked('onboarding', 'permissions', 'done'),
  asked('onboarding', 'name', 'done'),
  asked('lessons', 'lessons', 'later'),
  asked('onboarding', 'appearance', 'done', 'client'),
  asked('layouts', 'layout', 'done', 'client'),
  asked('voice', 'voice', 'done', 'client'),
  asked('voice', 'speedups', 'done', 'client'),
];

/** A new device on a machine the run never walked: the real summary of what the machine recorded for each tool. */
const freshOf = (codex: SummaryStep['state']): readonly SummaryStep[] => {
  const view = (plugin: string, group: string, state: SummaryStep['state']) =>
    ({ plugin, id: 'installed', title: group, group, order: 1, side: 'daemon', state }) as never;
  const flow = flattenFlow({
    journey: 'first-time',
    target: 'fy_daemon_a',
    daemons: [
      {
        id: 'fy_daemon_a',
        name: 'Studio',
        steps: [view('claude-code', 'Claude Code', 'skipped'), view('codex', 'Codex', codex)],
      } as never,
    ],
    ledger: EMPTY_LEDGER,
  });
  const none: ReadonlySet<string> = new Set();
  return summaryOf(flow, { hidden: none, outcomes: {}, answered: none, unaskedAnswered: none });
};
STEPS.fresh = freshOf('skipped');
STEPS['fresh-no-codex'] = freshOf('later');

/** The shell's theme store paints the default look on mount, so the picked style, palette and mode are written over it a moment later. */
function PaintLook(): null {
  useEffect(() => {
    if (!params.has('style')) return;
    const timer = setTimeout(() => {
      html.setAttribute('data-style', params.get('style') ?? 'studio');
      html.setAttribute('data-palette', params.get('palette') ?? 'studio');
      html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
    }, 100);
    return () => clearTimeout(timer);
  }, []);
  return null;
}

const noop = (): void => undefined;
const StandIn = () => (
  <svg
    role="img"
    viewBox="0 0 240 190"
    className="fy-ferret"
    data-stand-in=""
    aria-hidden="true"
    style={{ display: 'block', width: '100%' }}
  >
    <title>stand-in</title>
    <circle cx="120" cy="95" r="80" fill="currentColor" opacity="0.4" />
  </svg>
);
const PICTURE =
  params.get('picture') === 'none' ? null : (
    <div data-panel="access.end-mascot">
      <StandIn />
    </div>
  );
const href = (_daemon: string, plugin: string, screen: string): string | undefined =>
  scene === 'bare' ? undefined : `/d/studio-mac/${plugin}/${screen}`;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <ScreenHrefProvider href={href}>
      <PaintLook />
      {/* The real shell draws a chrome-less screen inside a fixed box whose main area scrolls (the sticky footer rests on it). */}
      <div style={{ bottom: 0, display: 'flex', left: 0, position: 'fixed', right: 0, top: 0 }} data-scene-frame="">
        <main
          style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', position: 'relative' }}
          data-scene-main=""
        >
          <div className="fy-sf-root" data-scene-ready="">
            <LivingBackground />
            <EndPage
              daemon="studio-mac"
              {...(params.get('opens') === '1'
                ? { opens: { label: 'Open Atlas', href: '/d/studio-mac/projects/atlas' } }
                : {})}
              onBack={noop}
              summary={STEPS[scene] ?? STEPS.later ?? []}
              {...(readParam === null ? {} : { runtimesRead: readParam })}
              picture={PICTURE}
              {...(scene === 'defaults' ? { offers: ['projects.github'] } : {})}
            />
          </div>
        </main>
      </div>
    </ScreenHrefProvider>,
  );

document.head.append(Object.assign(document.createElement('style'), { textContent: '.fy-spf__title{position:relative;top:-400px}' }));
