/**
 * The browser entry for the 300 ms wait gate on the folder explorer's "Reading your home folder…" status, over the REAL
 * `FolderExplorer` and the real stylesheet, every frame sampled.
 *
 *   ?theme=<family>-<mode>
 *
 * The folder read is HELD: it answers only when the test calls `window.__wait.answer()`, never on a timer, so how long it
 * "took" is the test's to choose (it drives the page's animation clock, which the gate runs on) and a loaded runner
 * cannot make a 250 ms read late. `window.__wait.present()` says the status is in the DOM; `window.__wait.visible()`
 * says it is painted: its computed opacity, and every ancestor's, is above zero.
 */

import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FolderExplorer } from '../../../../app/features/folder-explorer/folder-explorer.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

/** The one held read: what answers it. */
const held = { answer: (): void => undefined };

function Scene() {
  const [waiting, setWaiting] = useState(true);
  useEffect(() => {
    held.answer = () => setWaiting(false);
  }, []);
  return waiting ? (
    <FolderExplorer
      error={null}
      listing={null}
      loading
      onMakeFolder={async () => null}
      onOpen={() => undefined}
      onShowHiddenChange={() => undefined}
      onViewChange={() => undefined}
      showHidden={false}
      view="list"
    />
  ) : (
    <p data-done="">Done</p>
  );
}

const LOADER = '[data-explorer-state="loading"] [role="status"]';

const statuses = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(LOADER)];
(window as unknown as { __wait: unknown }).__wait = {
  answer: () => held.answer(),
  present: () => statuses().length > 0,
  visible: () =>
    statuses().some(element => {
      for (let node: HTMLElement | null = element; node !== null; node = node.parentElement)
        if (Number(getComputedStyle(node).opacity) <= 0.01) return false;
      return true;
    }),
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="p-4">
      <Scene />
    </div>,
  );
