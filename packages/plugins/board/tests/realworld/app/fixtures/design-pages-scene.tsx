/**
 * The browser entry for a document of several pages: the REAL `WorkDocument` over the registry's real halves, with made-up pages.
 *
 *   ?theme=<palette>-<mode>&style=paint
 *   ?panel=1        the document stands in a column of 400 px beside something else (the side panel), whatever the window's width
 *   ?pages=40       forty pages instead of the garden's nine
 *   ?open=when      the page that is open first
 *   ?was=1          the page "When it waters" was read before, with another text: the lines beside what changed, and before and after
 *   ?slow=1         only the open page is there; `window.arrive()` brings the others
 */
import { type ChangeReads, ChangesSince } from '@ferretry/app';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { diffBlocks } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDocPlace } from '../../../../app/hooks/use-doc-place.ts';
import { ReadCount } from '../../../../app/views/detail/read-count.tsx';
import { WorkDocument } from '../../../../app/views/detail/work-document.tsx';
import { ApproveSpec } from '../../../../app/views/detail/work-sections.tsx';
import { GARDEN, manyPages, WHEN_BEFORE } from '../../../support/app/garden-pages.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
const style = params.get('style');
if (style !== null) {
  document.documentElement.dataset.style = style;
  document.documentElement.dataset.palette = theme.slice(0, theme.lastIndexOf('-'));
}
const count = Number(params.get('pages') ?? '0');
const was = params.get('was') === '1';
const all = (
  count > 0
    ? manyPages(count)
    : GARDEN.map(each => (was && each.id === 'when' ? { ...each, was: WHEN_BEFORE ?? '' } : each))
).map(each => ({ ...each, approved: true }));
const AT = '2026-08-01T16:00:00.000Z';
const when = GARDEN.find(({ id }) => id === 'when');
const READS: ChangeReads = {
  previous: async () => ({ at: AT }),
  changes: async () => ({
    at: AT,
    changes: [{ key: 'when', label: 'When it waters', before: WHEN_BEFORE, after: when?.markdown }],
  }),
};
const panel = params.get('panel') === '1';
const href = (id: string): string => `/task/C12?page=${id}`;

function Scene() {
  const place = useDocPlace(false);
  const [first] = useState(() => params.get('open') ?? all[0]?.id);
  const [here, setHere] = useState(params.get('slow') !== '1');
  (window as unknown as { arrive: () => void }).arrive = () => setHere(true);
  const page = place.page ?? first;
  const pages = here
    ? all
    : all.map(each => (each.id === first ? each : { ...each, markdown: undefined as unknown as string }));
  return (
    <WorkDocument
      actions={(go, next) => (
        <div className="fy-work-doc__yes">
          <ReadCount onOpen={go} total={pages.length} unread={pages.slice(1)} />
          {next === undefined ? null : (
            <button className="kt-btn fy-work-doc__next" onClick={() => go(next.id)} type="button">
              Next page
            </button>
          )}
          <ApproveSpec onApprove={async () => ({ ok: true, value: null })} version={3} waits={false} />
        </div>
      )}
      foot
      {...(place.before === undefined ? {} : { before: { ...place.before, page: place.before.page ?? first } })}
      onPage={place.open}
      page={page}
      pageHref={href}
      pages={pages}
      state="waits"
      stateText="waits for your yes"
      task="C12"
      title="How shall the garden be watered?"
      version={3}
      {...(was ? { onEnd: () => undefined } : {})}
    >
      {was && page === 'when' ? (
        <ChangesSince compare={diffBlocks} id="C12-when" reads={READS} subject="design:C12:when" version="3" />
      ) : null}
    </WorkDocument>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <WithRegisteredSurfaces>
    <div style={{ display: 'flex', height: '100dvh' }}>
      {panel ? <main style={{ flex: 1, padding: 24 }}>The chat stands here.</main> : null}
      <section
        data-reading=""
        style={{
          boxSizing: 'border-box',
          flex: panel ? '0 0 400px' : '1 1 auto',
          minWidth: 0,
          overflowY: 'auto',
          padding: 16,
          ...(panel ? { borderInlineStart: '1px solid var(--border)' } : {}),
        }}
      >
        <Scene />
      </section>
    </div>
  </WithRegisteredSurfaces>,
);
