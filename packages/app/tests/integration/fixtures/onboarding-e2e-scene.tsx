/**
 * The browser entry for the r10-1 onboarding gate: the REAL `App` over the REAL generated surfaces (every shipped plugin's app
 * half and stylesheet), an EMPTY paired list (a first visit), and TWO fake machines that pair by a fixed fake code. No daemon,
 * no network. `window.__fake` is the test's window onto each machine's side of every answer.
 *
 *   /            a first visit: the shell sends a device with no daemon to the first run
 *   ?theme=<family>-<mode>      ?style=<id>&palette=<id>&mode=light|dark (open wearing a look)      ?look=default (a fresh browser's own look, Paint; the scene starts on Studio otherwise)
 *   ?express=1   a new computer with no AI tool, for Express (onboarding-e2e-express.ts)
 *   ?paused=<plugin>[,<plugin>…]   the machines report that plugin as off and list none of its steps, as a daemon with it switched off does
 *
 * Pairing is REAL up to the wire: Access's pairing page reads the link, mints its device key in the browser, and asks the
 * (fake) `pairDirect`; the fake saves the key as the shell does after a sealed `paired` answer, and the machine is added.
 */
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import type { PairDirectInput } from '../../../src/connect/provides.ts';
import { type DaemonlessPorts, registeredDaemonless, registeredPasskey } from '../../../src/connect/provides.ts';
import { WebCryptoRelayCrypto } from '../../../src/session/webcrypto.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { generated } from '../../../src/generated/surfaces.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { writeRecord } from '../../../src/storage/records.ts';
import { THEME_PREFERENCES_KEY, ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { FAKE_CODE, FakeDaemon, type FakeStep, MACHINES } from './onboarding-e2e-daemon.ts';
import { extraRoutes } from './onboarding-e2e-routes.ts';
import { expressRoutes } from './onboarding-e2e-express.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

// The scene's own query survives the pairing page's real document load (see `list` below): the first load keeps it for this tab.
const SCENE_QUERY = 'fy:scene:onboarding-e2e';
const SCENE_KEYS = ['theme', 'latency', 'paused', 'projects', 'style', 'palette', 'mode', 'look', 'express'];
const params = new URLSearchParams(window.location.search);
if (SCENE_KEYS.some(key => params.has(key)))
  window.sessionStorage.setItem(
    SCENE_QUERY,
    new URLSearchParams([...params].filter(([key]) => SCENE_KEYS.includes(key))).toString(),
  );
else
  for (const [key, value] of new URLSearchParams(window.sessionStorage.getItem(SCENE_QUERY) ?? ''))
    params.set(key, value);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// r11-1b G6: ?latency=N makes every machine read and write answer N ms late (the machines answer at once by default).
const latencyMs = Number(params.get('latency') ?? 0);
const surfaces = generated.surfaces;
const paused = (params.get('paused') ?? '').split(',').filter(name => name !== '');
const overrides = Object.fromEntries(paused.map(name => [name, { on: false }]));

// ?projects=1: the machines also carry Projects' two device pages (the full journey's walk leaves them out).
const PROJECT_STEPS: readonly FakeStep[] =
  params.get('projects') !== null
    ? [
        {
          plugin: 'projects',
          id: 'first-ferret',
          title: 'Your first ferret',
          order: 90,
          side: 'client',
          group: 'Projects',
        },
        { plugin: 'projects', id: 'github', title: 'Connect GitHub', order: 91, side: 'client', group: 'Projects' },
      ]
    : [];
// A paused plugin offers the machine no steps (a switched-off plugin's steps are not listed).
const daemons = new Map<string, FakeDaemon>(
  MACHINES.map(machine => [
    machine.id,
    new FakeDaemon({
      ...machine,
      steps: [...machine.steps, ...PROJECT_STEPS].filter(step => !paused.includes(step.plugin)),
    }),
  ]),
);
const transports = new Map<string, FakeTransport>();
const transportOf = (id: string): FakeTransport => {
  const known = transports.get(id);
  if (known !== undefined) return known;
  const fake = daemons.get(id);
  if (fake === undefined) throw new Error(`no fake machine ${id}`);
  // ?express=1: a new computer with no AI tool, a vault, a made-up provider and a first ferret (onboarding-e2e-express.ts).
  const express = params.has('express') ? expressRoutes(fake) : undefined;
  const made = new FakeTransport(request => {
    if (request.path === '/v1/plugins') return json(inventoryOf(surfaces, overrides));
    const quick = express?.(request, asked => fake.answer(asked, extraRoutes(fake)));
    if (quick !== undefined) return quick;
    if (latencyMs <= 0) return fake.answer(request, extraRoutes(fake));
    return new Promise(resolve => window.setTimeout(() => resolve(fake.answer(request, extraRoutes(fake))), latencyMs));
  });
  // The machine is up: its event feed answers, so the shell reads it online (Onboarding's steps opener acts only on a live machine).
  made.autoOpenFeed = true;
  fake.accounts.onChange = (loginId, change) =>
    window.setTimeout(() => made.emit({ name: 'logins.changed', payload: { loginId, change } }), 0);
  transports.set(id, made);
  return made;
};

// What each machine left unanswered on this tab's earlier documents: the fakes start over at each document load.
const UNANSWERED = 'fy:scene:onboarding-e2e:unanswered';
const earlier = JSON.parse(window.sessionStorage.getItem(UNANSWERED) ?? '{}') as Record<string, string[]>;
const unansweredOf = (id: string): string[] => [...(earlier[id] ?? []), ...(daemons.get(id)?.unanswered ?? [])];
window.addEventListener('pagehide', () =>
  window.sessionStorage.setItem(
    UNANSWERED,
    JSON.stringify(Object.fromEntries([...daemons.keys()].map(id => [id, unansweredOf(id)]))),
  ),
);

(window as unknown as { __fake: unknown }).__fake = {
  daemon: (id: string) => {
    const fake = daemons.get(id);
    return fake === undefined
      ? undefined
      : {
          answers: fake.answers,
          states: Object.fromEntries(fake.states),
          requests: fake.requests,
          unanswered: unansweredOf(id),
          named: fake.named,
          writes: fake.writes,
          mutations: fake.mutations,
          runtimesMade: fake.accounts.made,
        };
  },
  ledger: () => window.localStorage.getItem('fy:onboarding:client'),
  code: FAKE_CODE,
};

/*
 * The paired list and the look live in this origin's localStorage, as `main.tsx` keeps them: the pairing page leaves by a real
 * document load (Access's `pair-page.tsx`, V-B20 a9ab3f49bd), so a list held in memory would be gone when the first run reloads.
 * Each test's browser context starts with empty storage, so every walk is still a first visit.
 */
const list = new DaemonList({ storage: window.localStorage, now: () => Date.now() });
const crypto = new WebCryptoRelayCrypto();

/** What the shell does on a sealed `paired` answer: the machine the QR pinned answers, and Access keeps the key. */
const pairDirect = async (input: PairDirectInput) => {
  if (input.code.replaceAll('-', '') !== FAKE_CODE.replaceAll('-', ''))
    throw new Error('the fake machine refuses this code');
  const machine = MACHINES.find(candidate => candidate.id === input.daemonId);
  if (machine === undefined) throw new Error('no fake machine answers at this fingerprint');
  const response = {
    deviceId: `fy_device_id_${machine.id.slice(-22)}`,
    idleExpiryDays: 30,
    daemonId: machine.id,
    daemonName: machine.name,
    capabilities: ['daemon-api'],
    carriers: [{ kind: 'direct', url: machine.address }],
  };
  await input.key.save(response as never);
  return { kind: 'paired' as const, response: response as never };
};

const daemonlessPorts: DaemonlessPorts = {
  crypto,
  subtle: window.crypto.subtle,
  indexedDB: window.indexedDB,
  now: () => Date.now(),
  after: (delayMs, run) => void window.setTimeout(run, delayMs),
  daemons: list,
  pairDirect,
  pair: async input => ({ ...(await pairDirect(input)), via: { kind: 'direct', address: input.address } }),
  hostedRelay: async () => ({ kind: 'undetermined', reason: 'this scene reads no relay directory' }),
};
const passkey = registeredPasskey(surfaces, {
  clientOf: (daemon, plugin) => runtime.passkeyClient(daemon, plugin),
  daemons: list,
  origin: window.location.origin,
  credentials: {
    create: async () => Promise.reject(new DOMException('no passkey here', 'NotAllowedError')),
    get: async () => Promise.reject(new DOMException('no passkey here', 'NotAllowedError')),
  },
});
const runtime: ShellRuntime = new ShellRuntime({
  appVersion: generated.appVersion,
  surfaces,
  daemons: list,
  connect: async daemon => transportOf(daemon.daemon),
  passkey: () => passkey.passkey,
  daemonless: { views: registeredDaemonless(surfaces, daemonlessPorts).views, location: () => window.location.href },
  address: window,
});
const storage = window.localStorage;
startOnStudio(storage);
// `?style=<id>&palette=<id>&mode=light|dark`: open the app already wearing that look (the stored preference the picker would write).
if (params.get('style') !== null)
  writeRecord(storage, THEME_PREFERENCES_KEY, {
    style: params.get('style'),
    palette: params.get('palette') ?? 'studio',
    mode: params.get('mode') ?? 'light',
    textScale: 'default',
  });

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <App
      runtime={runtime}
      themes={new ThemePreferenceStore(storage)}
      layouts={new DeviceLayoutStore(storage)}
      browser={window}
      scroll={new ScrollMemory(null)}
    />,
  );
