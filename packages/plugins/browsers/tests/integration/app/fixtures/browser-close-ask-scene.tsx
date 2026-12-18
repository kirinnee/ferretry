/**
 * The browser page list and its close ask over fake data (the REAL list, close hook, shared Dialog and stylesheet).
 *
 *   ?theme=<family>-<mode>
 *
 * Three pages: `app` (Kit is driving it), `docs` (the person's own) and `old` (it closed elsewhere: an ended chip).
 */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserSurfaceList } from '../../../../app/features/browser/browser-surface-list.tsx';
import { useBrowserPageClose } from '../../../../app/features/browser/use-browser-page-close.tsx';
import '../../../../app/features/browser/browser.css';
import type { BrowserPageSummary, BrowserStatus } from '../../../../contract/wire/browser.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const page = (id: string, name: string, extra: Partial<BrowserPageSummary> = {}): BrowserPageSummary => ({
  id,
  name,
  url: `https://${name}.example.invalid/`,
  title: name,
  ...extra,
});
const APP = page('p1', 'app', {
  ownerSessionId: 'kit',
  ownerName: 'Kit',
  openedBy: { by: 'agent', sessionId: 'kit' },
});
const DOCS = page('p2', 'docs', {
  ownerSessionId: 'kit',
  ownerName: 'Kit',
  openedBy: { by: 'human', deviceId: 'phone' },
});
const OLD = page('p3', 'old', { ownerSessionId: 'kit', ownerName: 'Kit' });

const Scene = () => {
  const [pages, setPages] = useState<readonly BrowserPageSummary[]>([APP, DOCS]);
  const [ended, setEnded] = useState<readonly BrowserPageSummary[]>([OLD]);
  const close = useBrowserPageClose(
    {
      act: async action => {
        if (action.action === 'close-page') setPages(current => current.filter(item => item.id !== action.pageId));
        return {} as never;
      },
      ended,
      clearEnded: id => setEnded(current => current.filter(item => item.id !== id)),
    },
    candidate => (candidate.id === 'p1' ? { name: 'Kit' } : null),
  );
  const status = { sessionId: 'kit', state: 'running', pages: [...pages] } as unknown as BrowserStatus;
  return (
    <div style={{ padding: 16 }}>
      <BrowserSurfaceList
        driverFor={candidate => (candidate.id === 'p1' ? { name: 'Kit' } : null)}
        endedPages={ended}
        onClearEnded={candidate => void close.requestClose(candidate)}
        onClosePage={candidate => void close.requestClose(candidate)}
        onOpenPage={() => undefined}
        selectedPageId="p1"
        status={status}
        takenOver={() => false}
      />
      {close.element}
    </div>
  );
};

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<Scene />);
