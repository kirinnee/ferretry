/**
 * The browser entry for a document of several pages: the REAL `WorkDocument` over the registry's real halves, with made-up pages.
 *
 *   ?theme=<palette>-<mode>&style=paint
 *   ?panel=1        the document stands in a column of 400 px beside something else (the side panel), whatever the window's width
 *   ?pages=40       forty pages instead of the garden's nine
 *   ?single=1       only the page "When it waters": a design of one page
 *   ?open=when      the page that is open first
 *   ?was=1          the page "When it waters" was read before, with another text: the lines beside what changed, and before and after
 *   ?comments=1     comments stand on the page "When it waters": one answered, one sent, one that waits, one whose words are gone
 *   ?slow=1         only the open page is there; `window.arrive()` brings the others
 */
import { type ChangeReads, ChangesSince } from '@ferretry/app';
import { WithRegisteredSurfaces } from '@ferretry/app/testing/settings-shell';
import { diffBlocks } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useDocPlace } from '../../../../app/hooks/use-doc-place.ts';
import type { DesignComments } from '../../../../app/hooks/use-design-comments.ts';
import { useCommentLayer } from '../../../../app/views/detail/use-comment-layer.tsx';
import { ReadCount } from '../../../../app/views/detail/read-count.tsx';
import { WorkDocument } from '../../../../app/views/detail/work-document.tsx';
import { ApproveSpec } from '../../../../app/views/detail/work-sections.tsx';
import type { DesignComment } from '../../../../contract/index.ts';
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
    : GARDEN.filter(({ id }) => params.get('single') !== '1' || id === 'when').map(each =>
        was && each.id === 'when' ? { ...each, was: WHEN_BEFORE ?? '' } : each,
      )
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

const SHA = 'a'.repeat(64);
const said = (words: string, sent = true) => ({ by: 'owner' as const, words, at: AT, sent });
const COMMENTS: readonly DesignComment[] = [
  {
    number: 1,
    quote: 'once a day',
    nth: 0,
    says: [
      said('Twice in a hot week?'),
      { by: 'ferret' as const, words: 'Yes: above **30 degrees** it waters twice.', at: AT, sent: true, version: 3 },
    ],
    state: 'answered' as const,
  },
  {
    number: 2,
    quote: 'the leaves are dry again by noon',
    nth: 0,
    says: [said('How do we know that?')],
    state: 'open' as const,
  },
  { number: 3, says: [said('Say who may change these rules.', false)], state: 'draft' as const },
  { number: 4, quote: 'a bed in the shade', nth: 0, says: [said('Which bed is that?')], state: 'open' as const },
].map(one => ({ page: 'when', sha: SHA, version: 2, ...one }));

/** The comments kept in this page only: enough to write one and to send them. */
const useSceneComments = (): DesignComments => {
  const [comments, setComments] = useState<readonly DesignComment[] | null>(
    params.get('comments') === '1' ? COMMENTS : null,
  );
  return {
    comments,
    said: null,
    busy: false,
    act: async act => {
      if (act.kind === 'say') {
        const { words, ...at } = act.comment;
        const one: DesignComment = { ...at, number: 5, version: 3, says: [said(words, false)], state: 'draft' };
        setComments(old => [...(old ?? []), one]);
      }
      return { kind: 'done' };
    },
  };
};

function Scene() {
  const place = useDocPlace(false);
  const [first] = useState(() => params.get('open') ?? all[0]?.id);
  const [here, setHere] = useState(params.get('slow') !== '1');
  (window as unknown as { arrive: () => void }).arrive = () => setHere(true);
  const page = place.page ?? first;
  const title = all.find(each => each.id === page)?.title;
  const layer = useCommentLayer(
    useSceneComments(),
    page === undefined || title === undefined ? undefined : { id: page, title, sha: SHA, bytes: 1 },
  );
  const pages = here
    ? all
    : all.map(each => (each.id === first ? each : { ...each, markdown: undefined as unknown as string }));
  return (
    <WorkDocument
      actions={(go, next) => (
        <div className="fy-work-doc__yes">
          <ReadCount onOpen={go} total={pages.length} unread={pages.slice(1)} />
          {layer.foot}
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
      beside={layer.beside}
      onPage={place.open}
      over={layer.over}
      tools={layer.tools}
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
