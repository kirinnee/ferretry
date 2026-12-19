/**
 * Browser entry for archiving (Projects design, "Archived", "Deleted", "Re-added") over FAKE data: the REAL screens, each from a
 * client or a set of props that answer from nothing but this file. No network.
 *
 *   ?theme=<family>-<mode>&view=list|archived|ask|archived-section|banner|offer|gone
 *   list: the projects list, one project set aside (muted card, chip, "Archived (1)" filter); archived: the same list after the
 *   filter is pressed; ask: the settings Archive section with its cleanup offer open; archived-section: the same section for an
 *   archived project; banner: the line on an archived project's page; offer: "Bring back <name>'s board"; gone: a deleted id.
 */
import { RouterProvider } from '@ferretry/app/testing/router';
import { createRoot } from 'react-dom/client';
import { ProjectInfoSchema, type TombstoneRef } from '../../../../contract/index.ts';
import { ArchiveSection } from '../../../../app/features/archive/archive-section.tsx';
import { ArchivedBanner } from '../../../../app/features/archive/archived-banner.tsx';
import { BringBackOffer } from '../../../../app/features/archive/bring-back-offer.tsx';
import { ProjectGone } from '../../../../app/features/archive/project-gone.tsx';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import type { ProjectsSlice } from '../../../../app/lib/projects-store.ts';
import { ProjectsHub } from '../../../../app/views/projects-hub.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'list';

const id = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const live = ProjectInfoSchema.parse({
  id: id(1),
  name: 'site',
  path: '/fake/site',
  source: 'existing-folder',
  createdAt: '2026-08-01T10:00:00.000Z',
  repos: [{ path: '.', remote: 'https://github.com/fake-org/site', provider: 'github' }],
  git: { commonDirectory: '/fake/site/.git' },
});
const old = ProjectInfoSchema.parse({
  id: id(2),
  name: 'old-docs',
  path: '/fake/old-docs',
  source: 'existing-folder',
  createdAt: '2026-06-01T10:00:00.000Z',
  archivedAt: '2026-12-01T10:00:00.000Z',
});
const slice: ProjectsSlice = { projects: [live, old], status: 'ready', error: null, readAt: 1 };
const deleted = { id: id(3), name: 'old-board', deletedAt: '2026-10-01T10:00:00.000Z' } as TombstoneRef;

const quiet = { call: async () => undefined } as unknown as ProjectsClient;
const goneClient = {
  call: async () => {
    throw Object.assign(new Error('old-board was deleted, so this project is gone.'), { status: 410, code: 'gone' });
  },
} as unknown as ProjectsClient;

const press = (selector: string, then?: () => void): void => {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) return void setTimeout(() => press(selector, then), 50);
  found.click();
  then?.();
};

const screen = () => {
  switch (view) {
    case 'ask':
    case 'ask-pending':
    case 'archived-section':
      return (
        <div className="max-w-[720px]">
          <ArchiveSection
            name="site"
            archivedAt={view === 'archived-section' ? old.archivedAt : undefined}
            state={{ phase: 'idle' }}
            loadCleanable={async () => [
              {
                path: '/fake/site-worktrees/a/site/fix-one',
                identity: { recordId: 'r1', branchRef: 'refs/heads/fix-one', checkout: '1:2', head: 'a'.repeat(40) },
              },
              {
                path: '/fake/site-worktrees/a/site/fix-two',
                identity: { recordId: 'r2', branchRef: 'refs/heads/fix-two', checkout: '1:3', head: 'b'.repeat(40) },
              },
            ]}
            loadRunning={() => (view === 'ask-pending' ? new Promise<number>(() => {}) : Promise.resolve(2))}
            onArchive={() => undefined}
            onUnarchive={() => undefined}
          />
        </div>
      );
    case 'banner':
      return (
        <div className="max-w-[720px] p-panel">
          <ArchivedBanner client={quiet} project={old} onUnarchived={() => undefined} />
        </div>
      );
    case 'offer':
      return (
        <div className="max-w-[720px] p-panel">
          <BringBackOffer deleted={deleted} onChoose={() => undefined} />
        </div>
      );
    case 'gone':
      return <ProjectGone client={goneClient} projectId={deleted.id} onOpenProjects={() => undefined} />;
    default:
      return (
        <div style={{ height: '100dvh' }}>
          <RouterProvider>
            <ProjectsHub
              slice={slice}
              suggestions={[]}
              suggestionsError={null}
              ferrets={[]}
              daemon="fake"
              status={null}
              onRegister={async () => true}
              onDismiss={() => undefined}
              projectHref={projectId => `/d/fake/projects/${projectId}`}
              onNavigate={() => undefined}
              now={Date.parse('2026-12-17T12:00:00.000Z')}
            />
          </RouterProvider>
        </div>
      );
  }
};

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(<div data-scene-ready="">{screen()}</div>);
  if (view === 'archived') press('[data-projects-filter-archived]');
  if (view === 'ask' || view === 'ask-pending') press('[data-archive-ask]');
}
