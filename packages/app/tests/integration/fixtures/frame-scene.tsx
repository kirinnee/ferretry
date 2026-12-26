/**
 * The browser entry for "the frame lays the ferret page and the agenda out": the REAL `App` (router, frame, layout engine,
 * default layout, stylesheet) over ONE FAKE machine that answers an inventory and grants — no daemon, no network.
 *
 *   /d/ws/agenda            a stand-in agenda page in the main column, the ferret list in the side column as the
 *                           default layout holds it, and the status line a background view draws in flow
 *   /d/ws/ferrets/zoe       a ferret page: a stand-in for Conversation's chat beside `<PanelSlot slot="ferret.side">` —
 *                           the REAL slot, drawing the panels the DEFAULT layout lists, each a stand-in carrying the id
 *                           and plugin a real manifest declares
 *   ?theme=<family>-<mode>
 *
 *   ?fetched=1             the first side panel (`queue`) is a plugin's client half FETCHED from a daemon: the SHIPPED walled frame
 *                          (`PluginFrame`, `DaemonWall`, `/plugin-frame.html`) running the sample added plugin (`examples/plugins/hello-panel`)
 *                          over a fake port that answers its one route; the page's own theme paints it
 *
 * Only what a plugin draws is a stand-in (an app test reaches another package only through its contract); the frame, the
 * slot, the default layout and the stylesheet are the ones that ship. Everything on screen is fake data.
 */

import { type Manifest, type PanelProps, implementApp } from '@ferretry/kernel/manifest';
import { DEFAULT_LAYOUT } from '@ferretry/plugin-layouts/contract';
import { type ReactNode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { type DaemonlessPorts, provideToShell, registeredDaemonless } from '../../../src/connect/provides.ts';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { DeviceLayoutStore } from '../../../src/layout/device-layout.ts';
import type { PasskeyHandler, PasskeyProvision } from '../../../src/passkey/passkey.ts';
import { useFramePaint } from '../../../src/loading/panels.tsx';
import { PluginFrame } from '../../../src/loading/plugin-frame.tsx';
import { DaemonWall } from '../../../src/loading/wall.ts';
import { ScrollMemory } from '../../../src/scroll/scroll-memory.ts';
import { App } from '../../../src/shell/app.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { FerretWorkspace } from '../../../src/shell/ferret-workspace.tsx';
import { SidePaneToggle } from '../../../src/shell/side-pane-toggle.tsx';
import { TryBannerHost } from '../../../src/shell/try-banner.tsx';
import { PanelSlot } from '../../../src/shell/views.tsx';
import { useWorkspaceInstanceList } from '../../../src/shell/workspace-instances-context.tsx';
import { useFerretWorkspace } from '../../../src/shell/ferret-workspace-actions.tsx';
import { memoryStore } from '../../../src/storage/records.ts';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { Loading } from '../../../src/ui/loading.tsx';
import { CORE, FakeTransport, inventoryOf, json } from '../../unit/client/fixtures.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// `?tall=1` makes the page's own content far taller than the window, as a long inbox or conversation is.
const TALL = params.get('tall') === '1';
// `?header=modes` draws the ferret header as the real chat page does: the name and the status on one line and ONE "Modes" button at its end
// (the chips and switches live behind it), so the chrome above the first chat line can be measured as a person sees it.
const HOST_STATE = params.get('host') === 'unnamed' ? 'unnamed' : params.get('host') === 'named' ? 'named' : null;
const MODES_HEADER = params.get('header') === 'modes';
// `?safe=1` makes the fake composer the screen's bottom-inset owner the real one is (`fy-chat-input` + `data-safe-bottom`).
const SAFE_BOTTOM = params.get('safe') === '1';
const tallBlock = (what: string): ReactNode =>
  TALL ? <div data-tall-filler="" style={{ height: 3_000, flexShrink: 0 }}>{`Fake ${what}: a tall page.`}</div> : null;

const manifestOf = (id: string, extra: Record<string, unknown> = {}): Manifest =>
  ({ id, title: id, version: '5.0.0', api: 5, core: false, kinds: ['view'], ...extra }) as unknown as Manifest;

const entryOf = (manifest: Manifest, app: SurfaceEntry['app'], core = false): SurfaceEntry => ({
  id: manifest.id,
  title: manifest.title,
  core,
  contract: `h-${manifest.id}`,
  consumes: [],
  manifest,
  ...(app === undefined ? {} : { app }),
});

// ─── a stand-in for the agenda page: the column the real page fills, with the width rules it has ─────────────────────────
// (the real page and its ⋯ menu are drawn by the Agenda plugin's own visual test, `inbox-item-menu.visual.test.ts`; an app
// test reaches another package only through its contract, so this scene holds what the FRAME decides: the column's width.)

function AgendaScreen(): ReactNode {
  return (
    <div
      className="fy-attn-inbox"
      data-agenda-stand-in=""
      style={{ height: '100%', boxSizing: 'border-box', padding: '16px max(16px, calc((100% - 56rem) / 2)) 16px' }}
    >
      <h2 style={{ margin: 0 }}>Inbox 2</h2>
      <section data-agenda-item="" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
        <strong>Which fix should I apply?</strong>
        <p>Fake item: the page column is as wide as the frame leaves it.</p>
      </section>
      {tallBlock('inbox')}
    </div>
  );
}

// What Connections' relay-fallback watcher draws while the direct address stands in for the relay: a status line, IN FLOW
// (`connections/app/features/carrier/relay-fallback-notice.tsx`: the same markup, hosted by a stub plugin).
const RELAY_FALLBACK_LINE = 'Couldn’t reach it through the relay, using the direct connection.';

// A stand-in for Ferrets' New ferret page (`/d/ws/new`): a form about the size of the real one, so a loader drawn over it shows.
function NewFerretStand(): ReactNode {
  return (
    <form
      aria-label="New ferret"
      data-new-ferret=""
      style={{ display: 'grid', gap: 14, maxWidth: 720, margin: '0 auto', padding: 16 }}
    >
      <h1 style={{ margin: 0, fontSize: 22 }}>New ferret</h1>
      {['Runtime', 'Where it works', 'Model', 'Label'].map(label => (
        <label key={label} style={{ display: 'grid', gap: 4, fontWeight: 600 }}>
          {label}
          <input placeholder={`Fake ${label.toLowerCase()}`} style={{ font: 'inherit', padding: 8 }} />
        </label>
      ))}
      <label style={{ display: 'grid', gap: 4, fontWeight: 600 }}>
        Opening prompt
        <textarea
          placeholder="Describe what you want the agent to do…"
          rows={6}
          style={{ font: 'inherit', padding: 8 }}
        />
      </label>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="kt-btn" type="button">
          Cancel
        </button>
        <button className="kt-btn" data-variant="primary" type="button">
          Create ferret
        </button>
      </div>
    </form>
  );
}

// ─── stand-ins: the ferret list (the side column), the chat beside the side pane, the side panels ─────────────────────

const FERRETS = [
  ['Fixture running', 'zoe'],
  ['Release train', 'kai'],
  ['Docs sweep', 'hadi'],
  ['Ledger rewrite', 'piper'],
];

// `?list=projects`: the list as a real machine's looks to a person: several projects, each with ferrets, some active and some
// ended (the drawer-list scene, `phone-drawer-list.visual.test.ts`). The REAL list is Ferrets' and is held by its own suites.
const PROJECT_FERRETS = [
  ['zoe-1', 'Fixture running', 'ferretry', 'working'],
  ['kai-1', 'Release train', 'ferretry', 'idle'],
  ['hadi-1', 'Docs sweep', 'notes', 'idle'],
  ['piper-1', 'Ledger rewrite', 'ledger', 'working'],
  ['ora-1', 'Old migration', 'ledger', 'stopped'],
  ['juno-1', 'Spike on search', 'search', 'stopped'],
] as const;

function ProjectFerretListScreen(): ReactNode {
  const projects = [...new Set(PROJECT_FERRETS.map(([, , project]) => project))];
  return (
    <div className="fy-sbar__ferrets" data-ferret-list="">
      {projects.map(project => (
        <section aria-label={project} key={project} style={{ padding: '4px 0 8px' }}>
          <h2 className="fy-sbar__project" style={{ margin: 0, fontSize: 12, opacity: 0.7 }}>
            <span>{project}</span>
          </h2>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {PROJECT_FERRETS.filter(([, , of]) => of === project).map(([id, title, , state]) => (
              <li data-sbar-session={id} key={id} style={{ padding: '8px 0', opacity: state === 'stopped' ? 0.6 : 1 }}>
                <a href={`/d/ws/ferrets/${id}`}>{title}</a>
                <div style={{ opacity: 0.6, fontSize: 12 }}>{state}</div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function FerretListScreen(): ReactNode {
  if (params.get('list') === 'projects') return <ProjectFerretListScreen />;
  return (
    <div className="fy-sbar__ferrets" data-ferret-list="">
      {/* Ferrets' own header row (`ferret-list.tsx`): the Mine / All / Agents segments with their counts, the ⋯ options button beside them. */}
      <div className="fy-sbar__filters" style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '4px 0 8px' }}>
        <fieldset
          aria-label="Show ferrets"
          style={{
            display: 'flex',
            flex: 1,
            gap: 2,
            margin: 0,
            padding: 2,
            border: '1px solid var(--border)',
            borderRadius: 8,
          }}
        >
          {(
            [
              ['mine', 'Mine', 2],
              ['all', 'All', 4],
              ['agents', 'Agents', 2],
            ] as const
          ).map(([mode, label, count]) => (
            <button
              aria-pressed={mode === 'mine'}
              data-sbar-filter={mode}
              key={mode}
              type="button"
              style={{
                flex: 1,
                border: 0,
                borderRadius: 6,
                padding: '4px 6px',
                font: 'inherit',
                fontSize: 12,
                color: 'var(--fg)',
                background: mode === 'mine' ? 'var(--select-fill)' : 'transparent',
              }}
            >
              {label} <span style={{ opacity: 0.6 }}>{count}</span>
            </button>
          ))}
        </fieldset>
        <button
          aria-label="List options"
          type="button"
          style={{
            border: 0,
            background: 'transparent',
            color: 'var(--muted)',
            fontSize: 18,
            lineHeight: 1,
            padding: '2px 6px',
          }}
        >
          ⋯
        </button>
      </div>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {FERRETS.map(([title, callsign]) => (
          <li key={callsign} style={{ padding: '8px 0' }}>
            <a href={`/d/ws/ferrets/${callsign}`}>{title}</a>
            <div style={{ opacity: 0.6, fontSize: 12 }}>{callsign} · fake ferret</div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What Conversation's chat page draws: the log and the `ferret.side` slot, as the REAL `FerretWorkspace` lays them out (beside each other wide, one at a time behind chips on a phone). */
function FerretPageScreen(): ReactNode {
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-col overflow-clip" data-session="zoe">
      {/* The real chat's header bar: the name and status, Modes (with `?header=modes`) and the side column's toggle at its end. */}
      <div className="flex min-w-0 items-center" data-ferret-header="">
        <div className="min-w-0 flex-1">
          <PanelSlot daemon="ws" slot="ferret.toolbar" subject="zoe" />
        </div>
        {MODES_HEADER ? (
          <div
            className="fy-modes"
            data-modes-menu=""
            style={{ display: 'flex', alignItems: 'center', paddingRight: 12 }}
          >
            <button className="kt-btn kt-btn--sm" data-modes-trigger="" type="button">
              Modes
            </button>
          </div>
        ) : null}
        <div className="flex shrink-0 items-center pr-2">
          <SidePaneToggle daemon="ws" subject="zoe" />
        </div>
      </div>
      <FerretWorkspace
        chat={
          <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-chat="">
            <div data-transcript="" style={{ flex: '1 1 0', minHeight: 0, padding: 16, overflowY: 'auto' }}>
              <p>Fake conversation: the chat log would be here.</p>
              <p>It keeps what is left of the row once the side pane has its column.</p>
              {tallBlock('conversation')}
            </div>
            {/* The composer is the real one's size: a text box, a model chip and the send button, about 170px. */}
            {SAFE_BOTTOM ? (
              <div
                className="fy-chat-input"
                data-composer=""
                data-safe-bottom=""
                style={{ borderTop: '1px solid var(--border)', background: 'var(--surface)' }}
              >
                <div data-composer-field="" style={{ height: 48, margin: 8, border: '1px solid var(--border-strong)' }}>
                  Fake composer
                </div>
              </div>
            ) : (
              <div data-composer="" style={{ flex: '0 0 170px', padding: 16, borderTop: '1px solid var(--border)' }}>
                Fake composer
              </div>
            )}
          </div>
        }
        daemon="ws"
        subject="zoe"
      />
    </main>
  );
}

/** The plugin each side panel really belongs to (from the manifests), so the stand-in's `data-panel` reads true. */
const OWNER: Readonly<Record<string, string>> = {
  'ferret-agenda': 'agenda',
  queue: 'conversation',
  'cards-of-ferret': 'board',
  terminals: 'terminals',
  console: 'terminals',
  processes: 'terminals',
  browser: 'browsers',
  files: 'ferrets',
  instructions: 'ferrets',
  'ferret-warden': 'warden',
  'mcp-servers': 'mcp',
  helpers: 'packs',
  skills: 'skills',
  usage: 'usage',
  insights: 'usage',
};
const SIDE = DEFAULT_LAYOUT.panels['ferret.side'] ?? [];

/**
 * The ferret's toolbar as the real plugins draw it (the ids and order are the manifests'): the name, the status, the
 * Hypermedia and Compact-memory chips, Info, Actions, and the Agenda-mode and Lessons switches with Lessons' full-width scan
 * bar. Only the shapes matter here (a heading, small buttons, a switch row, one bar); the words are the real ones.
 */
const chip = (label: string, value?: string) => () => (
  <button className="kt-btn" type="button">
    {label}
    {value === undefined ? null : <span style={{ marginLeft: 6, opacity: 0.7 }}>{value}</span>}
  </button>
);
const toggle = (label: string) => () => (
  <label style={{ display: 'flex', gap: 8, alignItems: 'center', minHeight: 44 }}>
    <input defaultChecked type="checkbox" />
    {label} <span style={{ opacity: 0.7 }}>On</span>
  </label>
);
// The real name and status panels' markup and metrics (`core/ferrets` header/name-panel.tsx, status-panel.tsx and their stylesheet) for the
// `?header=modes` header. The sizes are written inline: a scene reaches another package only through its contract, never its stylesheet.
const REAL_TOOLBAR: ReadonlyArray<readonly [string, () => ReactNode]> = [
  [
    'name',
    () => (
      <div
        className="fy-ferret-name"
        data-ferret-name=""
        style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0, flex: 1 }}
      >
        <h1 style={{ margin: 0, minWidth: 0, fontSize: 'var(--text-lg)', whiteSpace: 'nowrap' }}>Fixture running</h1>
        <span style={{ flexShrink: 0, color: 'var(--muted)', fontSize: 'var(--text-sm)' }}>zoe</span>
      </div>
    ),
  ],
  [
    'status',
    () => (
      <span
        className="fy-ferret-status"
        data-ferret-status="idle"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          color: 'var(--muted)',
          fontSize: 'var(--text-sm)',
          whiteSpace: 'nowrap',
        }}
      >
        <span>Your turn</span>
      </span>
    ),
  ],
];
const LEGACY_TOOLBAR: ReadonlyArray<readonly [string, () => ReactNode]> = [
  ['name', () => <strong>Fixture running</strong>],
  ['status', () => <span>Your turn</span>],
  ['hypermedia', chip('Hypermedia', 'Off')],
  ['compact-at', chip('Compact memory at…', 'Default')],
  ['info', chip('Info')],
  ['actions', chip('Actions')],
  ['ferret-agenda-mode', toggle('Agenda mode')],
  [
    'ferret-lessons',
    () => (
      <div
        className="flex min-w-0 flex-col gap-2 max-md:flex-row max-md:items-center max-md:gap-3"
        data-ferret-lessons=""
      >
        {toggle('Passive lessons')()}
        <button className="kt-btn" type="button">
          Scan this ferret for lessons…
        </button>
      </div>
    ),
  ],
];
const TOOLBAR = MODES_HEADER ? REAL_TOOLBAR : LEGACY_TOOLBAR;
// `?fetched=1`: ONE side panel is the sample added plugin in its sealed frame, over a fake daemon port (fake time, no network).
const FETCHED = params.get('fetched') === '1';
const FETCHED_WALL = new DaemonWall('ws', {
  request: async () => ({ status: 200, body: { now: '2026-12-17T20:00:00.000Z' } }),
  listen: () => () => undefined,
});
function FetchedStand(): ReactNode {
  const [source, setSource] = useState<string | undefined>(undefined);
  const [height, setHeight] = useState(120);
  const paint = useFramePaint();
  useEffect(() => {
    void fetch('/hello-panel.js')
      .then(response => response.text())
      .then(setSource);
  }, []);
  return (
    <section data-fetched-panel="" data-side-panel="queue" style={{ minWidth: 0 }}>
      {source === undefined ? null : (
        <PluginFrame
          height={Math.min(600, Math.max(40, height))}
          mode="mount"
          onFailed={() => undefined}
          onResize={setHeight}
          paint={paint}
          view={{ section: 'panels', id: 'time', props: {} }}
          pluginId="hello-panel"
          source={source}
          title="hello-panel time"
          wall={FETCHED_WALL}
        />
      )}
    </section>
  );
}
const panelStand = (id: string) =>
  FETCHED && id === 'queue'
    ? FetchedStand
    : function SidePanel({ intent, subject }: PanelProps): ReactNode {
        // Ferrets' Instructions list opens a file in Files and brings Files on screen through the ferret's workspace.
        const workspace = useFerretWorkspace();
        const [opened, setOpened] = useState(false);
        useWorkspaceInstanceList(
          `stubs.${id}`,
          opened && (id === 'terminals' || id === 'browser')
            ? [{ id: 'one', label: id === 'terminals' ? 'Terminal 1' : 'Browser 1' }]
            : [],
          { select: () => {}, close: () => setOpened(false) },
        );
        useEffect(() => {
          if (
            (id === 'terminals' && intent?.action === 'new-terminal') ||
            (id === 'browser' && intent?.action === 'new-page')
          )
            setOpened(true);
        }, [intent]);
        return (
          <section
            data-intent={intent === undefined ? undefined : `${intent.action}#${String(intent.id)}`}
            data-side-panel={id}
            style={{ padding: 8, border: '1px solid var(--border)', borderRadius: 6 }}
          >
            <h3 style={{ margin: 0, fontSize: 13 }}>{id}</h3>
            <p style={{ margin: '4px 0 0', fontSize: 12, opacity: 0.7 }}>Fake {OWNER[id] ?? 'plugin'} panel.</p>
            {/* A panel with a row that is wider than the pane (the Terminals panel's toolbar was): it must not give the whole pane a sideways scroll. */}
            {id === 'terminals' ? (
              <pre style={{ margin: '4px 0 0', minWidth: 520 }}>
                session cwd · terminals unavailable · a row wider than the pane
              </pre>
            ) : null}
            {id === 'instructions' ? (
              <button
                data-open-in-files=""
                onClick={() => {
                  if (workspace !== null && workspace.ferret === subject) workspace.showPanel('files');
                }}
                type="button"
              >
                AGENTS.md
              </button>
            ) : null}
          </section>
        );
      };

const stub = (id: string, screens: { id: string; path: string; label?: string; order?: number; icon?: string }[]) =>
  manifestOf(id, {
    ui: {
      // A screen with no label is no menu entry (the Board and Asks' address-only pages).
      screens: screens.map(s =>
        s.label === undefined
          ? { id: s.id, path: s.path }
          : { id: s.id, path: s.path, nav: { label: s.label, icon: s.icon ?? 'inbox', order: s.order ?? 50 } },
      ),
      // One settings tab each, so `?work=off` has Agenda's and Board's to leave out of the Settings list.
      settings: [{ id: id, label: `${id[0]?.toUpperCase()}${id.slice(1)}`, order: 20, group: 'behaviour' }],
    },
  });

const ferretsManifest = manifestOf('ferrets', {
  core: true,
  ui: {
    screens: [
      { id: 'ferrets', path: 'ferrets', nav: { label: 'Ferrets', icon: 'list', order: 5 } },
      { id: 'ferret', path: 'ferrets/:ferret' },
      { id: 'new-ferret', path: 'new' },
    ],
  },
});
const agendaManifest = stub('agenda', [{ id: 'agenda', path: 'agenda', label: 'Inbox', icon: 'inbox', order: 11 }]);
// The Board has no menu entry: it lives in each project and beside the ferret.
const boardManifest = stub('board', [{ id: 'board', path: 'board/:project?' }]);
const projectsManifest = stub('projects', [
  { id: 'projects', path: 'projects', label: 'Projects', icon: 'folder', order: 35 },
]);
// The default nav lists Asks (`layouts/default.yaml`): without its screen a device layout laid over the default is refused.
// Asks' address-only page: the Inbox entry is the Agenda's own page (or Asks' `inbox` page while the Agenda is off).
const asksManifest = stub('asks', [{ id: 'asks', path: 'asks' }]);
const usageManifest = manifestOf('usage', {
  ui: {
    screens: [{ id: 'insights', path: 'insights', nav: { label: 'Insights', icon: 'chart', order: 3 } }],
    panels: [],
  },
});
const COMPOSER_TOOLS = DEFAULT_LAYOUT['composer.tools'] ?? [];
const panelsManifest = manifestOf('stubs', {
  ui: {
    panels: [
      ...SIDE.map((id, order) => ({ id, slot: 'ferret.side', order })),
      ...TOOLBAR.map(([id], order) => ({ id, slot: 'ferret.toolbar', order })),
      // The composer's tools the default layout lists: a device layout laid over the default is checked against these.
      ...COMPOSER_TOOLS.map((id, order) => ({ id, slot: 'composer.tools', order })),
    ],
  },
});

// A background view drawing a status line in flow, hosted by a stub plugin (a background view the frame mounts once per paired machine), over a router that
// says the relay is down: the line the sweep saw at the top right of the real app.
const connectionsManifest = manifestOf('relaynote', {
  actions: { routes: [{ key: 'POST /v1/relaynote/ping', minimum: 'authenticated', caller: 'any', audit: 'skip' }] },
  ui: { screens: [{ id: 'note', path: 'note' }] },
});
function RelayFallbackWatcher(): ReactNode {
  // `?relay=0`: the shell shots compare pages, not the status strip, so they leave the line out.
  if (params.get('relay') === '0') return null;
  return (
    <p role="status" className="fy-shell-line fy-shell-line--warn" data-relay-fallback="">
      {RELAY_FALLBACK_LINE}
    </p>
  );
}

// `?install=1`: a stand-in for Updates' install toast (`plugins/updates/app/views/install-offer.tsx`, which this package cannot import):
// the same contract the real one meets — a `role="status"` line carrying the shell's `fy-status-dock` class — with its words and
// buttons, drawn from the theme's own tokens. A suite there pins that the real toast carries the class.
function InstallToastStand(): ReactNode {
  if (params.get('install') !== '1') return null;
  return (
    <div
      role="status"
      data-install-toast="prompt"
      className="fy-status-dock"
      style={{
        alignItems: 'center',
        background: 'var(--accent-soft)',
        border: '1px solid var(--accent-border)',
        borderRadius: 6,
        boxShadow: '0 2px 8px rgba(0,0,0,.18)',
        color: 'var(--fg)',
        display: 'flex',
        gap: 8,
        padding: '6px 12px',
      }}
    >
      <p style={{ flex: 1, margin: 0 }}>
        <strong>Install Ferretry</strong> <span style={{ color: 'var(--muted)' }}>as an app</span>
      </p>
      <button className="kt-btn" data-install-accept="" type="button">
        Install
      </button>
      <button
        aria-label="Dismiss — don’t offer to install again on this device"
        className="kt-btn"
        data-install-dismiss=""
        type="button"
      >
        ✕
      </button>
    </div>
  );
}

// A stand-in for the Board page: the same shape as the real one (`plugins/board/app/views/board.css` `.fy-board`): a flex column
// that is the page's height and scrolls itself, a header (title, views, filters) ABOVE a read that draws its own page loader.
// `?boardSlow=<ms>`: that read answers that many ms late.
const BOARD_SLOW = Number(params.get('boardSlow') ?? '0');
function BoardStand(): ReactNode {
  const [reading, setReading] = useState(BOARD_SLOW > 0);
  useEffect(() => {
    if (BOARD_SLOW <= 0) return undefined;
    const timer = setTimeout(() => setReading(false), BOARD_SLOW);
    return () => clearTimeout(timer);
  }, []);
  return (
    <section
      aria-label="Board"
      data-board-stand=""
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        height: '100%',
        minHeight: 0,
        overflowY: 'auto',
        width: '100%',
      }}
    >
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>Board</h1>
        <nav aria-label="Board views" style={{ display: 'flex', gap: 6 }}>
          {['Kanban', 'List'].map(view => (
            <button className="kt-btn" key={view} type="button">
              {view}
            </button>
          ))}
        </nav>
      </header>
      {reading ? <Loading kind="page" label="Reading the board…" /> : <p>Fake board: three fake cards.</p>}
    </section>
  );
}
// `?late=<ms>`: the ferret toolbar's panels are still arriving (a lazy half's first draw) for that many ms, so the slot's own wait shows.
const LATE = Number(params.get('late') ?? '0');
const lateGate = LATE > 0 ? new Promise<void>(resolve => setTimeout(resolve, LATE)) : undefined;
let lateOver = LATE <= 0;
void lateGate?.then(() => {
  lateOver = true;
});
const late = (Panel: () => ReactNode) => (): ReactNode => {
  if (!lateOver && lateGate !== undefined) throw lateGate;
  return <Panel />;
};
const page = (text: string) => () => <p style={{ padding: 16 }}>{text}</p>;
const surfaces: readonly SurfaceEntry[] = [
  ...CORE.filter(entry => entry.id !== 'ferrets' && entry.id !== 'kernel' && entry.id !== 'asks'),
  // The kernel declares the one route the machine switcher reads (`host.yaml`, to know whether the machine goes by its host name).
  entryOf(
    manifestOf('kernel', {
      core: true,
      actions: { routes: [{ key: 'GET /v1/config/file', minimum: 'authenticated', caller: 'any', audit: 'skip' }] },
    }),
    undefined,
    true,
  ),
  entryOf(
    ferretsManifest,
    provideToShell(
      implementApp(ferretsManifest, {
        build: () => ({
          screens: { ferrets: FerretListScreen, ferret: FerretPageScreen, 'new-ferret': NewFerretStand },
        }),
      } as never),
      {},
    ),
    true,
  ),
  entryOf(
    agendaManifest,
    provideToShell(implementApp(agendaManifest, { build: () => ({ screens: { agenda: AgendaScreen } }) } as never), {}),
  ),
  entryOf(
    boardManifest,
    provideToShell(implementApp(boardManifest, { build: () => ({ screens: { board: BoardStand } }) } as never), {}),
  ),
  entryOf(
    projectsManifest,
    provideToShell(
      implementApp(projectsManifest, { build: () => ({ screens: { projects: page('Projects') } }) } as never),
      {},
    ),
  ),
  entryOf(
    asksManifest,
    provideToShell(implementApp(asksManifest, { build: () => ({ screens: { asks: page('Inbox') } }) } as never), {}),
  ),
  entryOf(
    usageManifest,
    provideToShell(
      implementApp(usageManifest, { build: () => ({ screens: { insights: page('Insights') } }) } as never),
      {},
    ),
  ),
  entryOf(
    connectionsManifest,
    provideToShell(implementApp(connectionsManifest, { build: () => ({}) } as never), {
      background: { 'relay-fallback': RelayFallbackWatcher, 'install-offer': InstallToastStand },
    }),
  ),
  entryOf(
    panelsManifest,
    provideToShell(
      implementApp(panelsManifest, {
        build: () => ({
          panels: {
            ...Object.fromEntries(SIDE.map(id => [id, panelStand(id)])),
            ...Object.fromEntries(TOOLBAR.map(([id, stand]) => [id, late(stand)])),
            ...Object.fromEntries(COMPOSER_TOOLS.map(id => [id, () => null])),
          },
        }),
      } as never),
      {},
    ),
  ),
];

// ─── one paired fake machine ─────────────────────────────────────────────────────────────────────────────────────────

const grants = {
  capabilities: [
    {
      capability: 'fleet',
      use: true,
      configure: true,
      granted: { use: true, configure: true },
      useRefusal: 'granted',
      configureRefusal: 'granted',
      mayGrant: false,
      origin: 'default',
    },
  ],
  governed: true,
  hostLocal: false,
  steppedUp: false,
};
// `?work=off`: the daemon's work switch is off, so its inventory says Board and Agenda are `off`. `?work=split` pairs a
// SECOND machine (`ws2`) that has the switch ON while `ws` has it off: each machine's own nav answers for itself.
const WORK = params.get('work');
const workIsOff = (machine: string): boolean => WORK === 'off' || (WORK === 'split' && machine === 'ws');
// `?slow=<ms>`: the daemon answers its plugin list that many ms late (a slow machine), so the shell's waiting state shows.
const SLOW = Number(params.get('slow') ?? '0');
const transportOf = (machine: string) =>
  new FakeTransport((request: TransportRequest): Promise<TransportAnswer> | TransportAnswer => {
    // `?blocked=1`: the daemon cannot read its plugin list, so no machine page may run (the recovery pages draw).
    if (request.path === '/v1/plugins' && params.get('blocked') === '1') return json({ error: 'fake failure' }, 500);
    if (request.path === '/v1/plugins' && SLOW > 0) {
      const answer = json(
        inventoryOf(surfaces, workIsOff(machine) ? { agenda: { on: false }, board: { on: false } } : {}),
      );
      return new Promise<TransportAnswer>(resolve => setTimeout(() => resolve(answer), SLOW));
    }
    if (request.path === '/v1/plugins')
      return json(inventoryOf(surfaces, workIsOff(machine) ? { agenda: { on: false }, board: { on: false } } : {}));
    if (request.path === '/v1/health') return json({ protocol: 1, version: '5.0.0' });
    if (request.path === '/v1/grants') return json(grants);
    // `?host=unnamed`: the machine has no `host.yaml` name, so it goes by its host name (the "Name this machine" offer); `?host=named` has one.
    if (request.path === '/v1/config/file' && HOST_STATE !== null)
      return json(
        HOST_STATE === 'named'
          ? { exists: true, text: 'name: "workshop"\n', etag: 'e1' }
          : { exists: false, text: '', etag: 'e0' },
      );
    return json({ ok: true });
  });
const transports = new Map<string, FakeTransport>();
const handler: PasskeyHandler = {
  need: () => undefined,
  confirm: async () => true,
  ask: async () => false,
  focus: () => undefined,
  locked: () => [],
  subscribe: () => () => undefined,
};
const provision = { handler, Prompts: () => null } as unknown as PasskeyProvision;
// `?twins=<n>`: that many OLDER pairings of the same machine at the same address, each paired a day apart (a daemon reset
// gives the machine a new identity and the browser keeps the old pairing), before the live one.
const TWINS = Number(params.get('twins') ?? '0');
const DAY = 86_400_000;
let clock = 1;
const list = new DaemonList({ storage: memoryStore(), now: () => clock });
for (let twin = 1; twin <= TWINS; twin += 1) {
  clock = twin * DAY;
  list.add({ daemon: `ws-old${twin}`, machine: 'workshop-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
}
clock = TWINS === 0 ? 1 : (TWINS + 1) * DAY;
list.add({ daemon: 'ws', machine: 'workshop-host', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
if (WORK === 'split')
  list.add({ daemon: 'ws2', machine: 'studio-host', deviceId: 'dev', address: 'http://127.0.0.1:40246' });
const runtime = new ShellRuntime({
  appVersion: '5.0.0',
  surfaces,
  daemons: list,
  connect: async paired => {
    const held = transports.get(paired.daemon) ?? transportOf(paired.daemon);
    transports.set(paired.daemon, held);
    return held;
  },
  passkey: () => provision,
  daemonless: {
    views: registeredDaemonless(surfaces, {} as DaemonlessPorts).views,
    location: () => window.location.href,
  },
});
const storage = memoryStore();
startOnStudio(storage);
// `?nav=<form>` and `?phonenav=<side>` lay this DEVICE's choice over the default layout, the way Settings › Layout's device scope does:
// icons | words (the sidebar foot), list, rail, bottom; `?phonenav=bottom` is the phone-only bottom bar switch.
const deviceLayouts = new DeviceLayoutStore(storage);
const NAV_FORMS: Readonly<Record<string, readonly (readonly [string, string])[]>> = {
  icons: [
    ['nav.style', 'dock'],
    ['nav.labels', 'icons'],
  ],
  words: [
    ['nav.style', 'dock'],
    ['nav.labels', 'words'],
  ],
  list: [['nav.style', 'list']],
  rail: [['nav.style', 'rail']],
  bottom: [['nav.side', 'bottom']],
};
for (const [path, value] of NAV_FORMS[params.get('nav') ?? ''] ?? []) deviceLayouts.set(DEFAULT_LAYOUT, path, value);
if (params.get('phonenav') === 'bottom') deviceLayouts.set(DEFAULT_LAYOUT, 'phone.nav.side', 'bottom');
// `?hide=<place>,<place>` leaves places out of the nav (a machine with some plugins off draws fewer): `projects.projects,usage.insights` is the five-place dock of the 5.0 preview.
const HIDE = params.get('hide') ?? '';
if (HIDE !== '') deviceLayouts.set(DEFAULT_LAYOUT, 'nav.hidden', HIDE);

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <>
      {/* `?try=1`: the red test-instance strip the owner's 5.0 preview draws, so a shot can show what sits under it. */}
      {params.get('try') === '1' ? <TryBannerHost banner={{ text: 'TEST INSTANCE · PREVIEW · no passkey' }} /> : null}
      <App
        runtime={runtime}
        themes={new ThemePreferenceStore(storage)}
        layouts={deviceLayouts}
        browser={window}
        scroll={new ScrollMemory(null)}
      />
    </>,
  );
