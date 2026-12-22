/** SCRATCH (not for the PR): pictures of the +project mark. ?scene=menu|chat|page &style=&mode= &w= */
import { createRoot } from 'react-dom/client';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ReferenceSurfaceProvider, ScreenHrefProvider } from '@ferretry/app';
import { WithAppHooks } from '../../../../../../app/src/testing/app-hooks.tsx';
import { defaultPaletteOf } from '../../../../../../app/src/theme/catalog.ts';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import '../../../../app/hypermedia/dh-styles.ts';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { ProjectInfoSchema } from '../../../../../projects/contract/index.ts';
import { ProjectHeader } from '../../../../../projects/app/features/project-page/project-header.tsx';

const params = new URLSearchParams(window.location.search);
const style = params.get('style') ?? 'studio';
const root = document.documentElement;
root.setAttribute('data-style', style);
root.setAttribute('data-palette', defaultPaletteOf(style as never));
root.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
root.dataset.theme = `${style}-${params.get('mode') === 'dark' ? 'dark' : 'light'}`;
const scene = params.get('scene') ?? 'menu';

const ENTRIES = [
  { token: 'ferretry', label: 'Ferretry', detail: '/home/kirin/Workspace/personal/ferretry' },
  {
    token: 'ferretry-docs',
    label: 'Ferretry docs',
    detail: '/home/kirin/Workspace/personal/ferretry-docs',
    aliases: ['docs'],
  },
  { token: 'fern-site', label: 'Fern site', detail: '/home/kirin/Workspace/personal/fern' },
  { token: 'old-site', label: 'Old site', detail: '/home/kirin/Workspace/personal/old', closed: true },
];

const client = {
  call: async (_route: string, init?: { query?: Record<string, string>; params?: Record<string, string> }) => ({
    ferret: init?.params?.ferretId ?? 'zoe',
    prefix: init?.query?.prefix ?? '',
    provided: init?.query?.prefix === '+',
    entries: init?.query?.prefix === '+' ? ENTRIES : [],
  }),
  subscribe: () => () => undefined,
} as unknown as PluginClient;

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const project = (id: string, name: string, handle: string, extra: Record<string, unknown> = {}) =>
  ProjectInfoSchema.parse({
    id,
    name,
    handle,
    path: `/home/kirin/Workspace/personal/${handle}`,
    source: 'existing-folder',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...extra,
  });
const LIVE = project('11111111-1111-4111-8111-111111111111', 'Ferretry', 'ferretry');
const ARCHIVED = project('22222222-2222-4222-8222-222222222222', 'Old site', 'old-site', {
  archivedAt: '2026-12-10T10:00:00.000Z',
});

const surface = {
  projectReferenceResolver: (handle: string) =>
    handle === 'ferretry' ? { handle, archived: false } : handle === 'old-site' ? { handle, archived: true } : null,
  projectHref: (handle: string) => `/d/home/projects/${handle}`,
  onProjectOpen: () => undefined,
};
const MESSAGE =
  'Moved the build into +ferretry and kept +old-site for reference. +ghost-project is not a project here, and `+ferretry` in code stays as written. Also fine: C++, a+b, +1 and +++.';

const provided = {
  'conversation.add-to-chat': {
    add: (_ferret: string, reference: string) => ({
      outcome: 'added',
      message: `Added ${reference} to the message box.`,
    }),
  },
};
const roster = [
  {
    id: 'zoe',
    name: 'zoe',
    harness: 'claude-code',
    folder: LIVE.path,
    state: 'working',
    stateAt: '2026-12-22T10:00:00.000Z',
  },
  { id: 'kai', name: 'kai', harness: 'codex', folder: LIVE.path, state: 'idle', stateAt: '2026-12-22T09:00:00.000Z' },
];
const projectsClient = {
  call: async (route: string) => (route === 'GET /v1/ferrets' ? roster : [LIVE, ARCHIVED]),
  subscribe: () => () => undefined,
} as never;

const api = { send: async () => ({ disposition: 'queued' }) as never };
(window as unknown as { __ready: boolean }).__ready = false;

const App = () => {
  if (scene === 'chat')
    return (
      <main className="bg-bg text-fg" style={{ padding: 16 }}>
        <ScreenHrefProvider href={(daemon, plugin, screen) => `/${daemon}/${plugin}/${screen}`}>
          <ReferenceSurfaceProvider surface={surface as never}>
            <HypermediaProse text={MESSAGE} />
          </ReferenceSurfaceProvider>
        </ScreenHrefProvider>
      </main>
    );
  if (scene === 'page')
    return (
      <WithAppHooks provided={provided}>
        <main className="bg-bg text-fg" style={{ padding: 16 }}>
          <ProjectHeader
            boardOffered
            client={projectsClient}
            daemon="home"
            folder="present"
            onBack={() => undefined}
            onCheckFolderAgain={() => undefined}
            onNavigate={() => undefined}
            project={LIVE}
            runtime={undefined}
          />
        </main>
      </WithAppHooks>
    );
  return (
    <ConversationClientProvider client={client}>
      <main
        className="flex h-full min-h-0 min-w-0 flex-col overflow-clip bg-bg text-fg"
        style={{ position: 'fixed', inset: 0 }}
      >
        <header style={{ padding: '8px 12px', borderBottom: '1px solid var(--border)' }}>zoe · working</header>
        <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
          <div className="fy-chat-log">
            <div className="fy-chat-log__messages" data-chat-messages="" />
          </div>
          <div className="fy-chat-input" data-session-input="">
            <div className="fy-chat-input__column">
              <Composer
                api={api}
                compact={window.innerWidth < 600}
                daemon={daemonConnection('home')}
                draftStore={new DaemonDraftStore(new MemoryStorage())}
                ferretId="zoe"
              />
            </div>
          </div>
        </div>
      </main>
    </ConversationClientProvider>
  );
};
createRoot(document.getElementById('root') as HTMLElement).render(<App />);
