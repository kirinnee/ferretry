/**
 * Browser entry for "Folder not found" (Projects design, "Folder moved") over FAKE data: the REAL recovery panel, driven by a
 * client that answers from a tiny fake home.
 *
 *   ?theme=<family>-<mode>&view=start|picker|refused|home|different
 *   start: the panel as the project page shows it; picker: after "Moved it?"; refused: the daemon's sentence under the panel;
 *   home: the home-folder question with its two choices; different: "This folder's repo is X; the project's was Y. Move anyway?".
 */
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import type { MoveProjectAnswer } from '../../../../contract/index.ts';
import { FolderMissing } from '../../../../app/features/move-folder/folder-missing.tsx';
import { MovedNotice } from '../../../../app/features/move-folder/moved-notice.tsx';
import { explorerViewPreference } from '../../../../app/features/folder-explorer/explorer-view-preference.ts';
import type { ProjectsClient } from '../../../../app/lib/client.ts';
import { PROJECT } from '../../../unit/app/support/client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
explorerViewPreference.write('list');
const view = params.get('view') ?? 'start';

const at = '2026-08-01T10:00:00.000Z';
const entry = (name: string) => ({ name, kind: 'folder' as const, isRepo: false, hidden: false, modifiedAt: at });
const HOME = '/home/sam';

const client: ProjectsClient = {
  call: async <Answer,>(route: string, init?: { query?: Record<string, string> }): Promise<Answer> => {
    if (route === 'POST /v1/projects/:id/move') {
      if (view === 'report' || view === 'uncertain') {
        const path = `/home/sam/${'long-project-name-'.repeat(8)}/linked-checkout`;
        return {
          ...PROJECT,
          worktrees: {
            repaired: 0,
            left: 1,
            reports: [
              view === 'uncertain'
                ? { path, reason: 'This path belongs to another repository; no repair command offered.' }
                : { path, command: `git --git-dir '/home/sam/project/.git' worktree repair '${path}'` },
            ],
          },
        } as Answer;
      }
      if (view === 'different')
        throw Object.assign(
          new Error(
            "This folder's repo is github.com/fake-org/other; the project's was github.com/fake-org/site. Move anyway?",
          ),
          { status: 422, code: 'different_repo' },
        );
      if (view === 'home')
        throw Object.assign(new Error('This is your whole home folder.'), { status: 422, code: 'home_folder' });
      throw Object.assign(new Error('moved is inside Other, which is already a project.'), {
        status: 422,
        code: 'inside_project',
      });
    }
    if (route !== 'GET /v1/projects/folders') throw new Error(`no route ${route}`);
    const path = init?.query?.path ?? HOME;
    return {
      path,
      crumbs: [{ name: '~', path: HOME }],
      entries: [entry('moved'), entry('notes')],
      truncated: false,
    } as Answer;
  },
};

const root = document.getElementById('root');
function Scene() {
  const [answer, setAnswer] = useState<MoveProjectAnswer | null>(null);
  return (
    <div data-scene-ready="" className="max-w-[720px] p-panel">
      {answer === null ? (
        <FolderMissing
          client={client}
          project={{ ...PROJECT, path: '/home/sam/old-place/ferretry' }}
          onMoved={setAnswer}
        />
      ) : (
        <MovedNotice answer={answer} />
      )}
    </div>
  );
}
if (root !== null) {
  createRoot(root).render(<Scene />);
  const click = (selector: string, then?: () => void) => {
    const found = document.querySelector<HTMLElement>(selector);
    if (found === null) {
      setTimeout(() => click(selector, then), 50);
      return;
    }
    found.click();
    then?.();
  };
  if (view !== 'start')
    click('[data-folder-missing-move]', () => {
      if (view === 'picker') return;
      // choose the open folder: the fake daemon refuses it
      const choose = (): void => {
        const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
          node => (node.textContent ?? '').trim() === 'Use this folder',
        );
        if (button === undefined) return void setTimeout(choose, 50);
        button.click();
      };
      choose();
    });
}
