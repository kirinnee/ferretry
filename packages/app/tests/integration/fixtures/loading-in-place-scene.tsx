/**
 * The browser entry for "a loader sits in the middle of the part it loads" (`loading-in-place.visual.test.ts`), over fake data: the
 * app's REAL `Loading kind="panel"` in the boxes real panels are: the side column's shown panel (a column of
 * a fixed height, with a plugin's plain `<section>` inside it and a header above the loader), a box with no height of its own, and a
 * DEEPER box (the loader's parent is not the panel's root: a list pane inside a column, as the Processes and Files tabs draw it).
 *
 *   ?theme=<family>-<mode>   the theme the page is drawn in
 *   ?case=side|free|deep    which box
 *   ?done=1                  the read has answered: the content stands where the loader was (for the "nothing jumps" check)
 *   ?slow=1                  a fake slow answer: the loader stays up for the picture (no timer ends it)
 */
import { createRoot } from 'react-dom/client';
import { Loading } from '../../../src/ui/loading.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const done = params.get('done') === '1';
const which = params.get('case') ?? 'side';

const Content = ({ lines }: { readonly lines: number }) => (
  <div data-content="">
    {Array.from({ length: lines }, (_, line) => `Fake line ${line + 1} of the panel`).map(text => (
      <p key={text} style={{ margin: '6px 0' }}>
        {text}
      </p>
    ))}
  </div>
);

/** The shown panel of the ferret's side column: `.fy-panel` is a column that fills the tab, its root a plain section. */
const Side = () => (
  <div
    className="fy-panel"
    data-box=""
    style={{ display: 'flex', flexDirection: 'column', height: '70vh', minHeight: 0, overflow: 'auto', padding: 8 }}
  >
    <section aria-label="Helpers" data-panel-root="">
      <h3 data-head="" style={{ margin: '0 0 8px' }}>
        Helpers
      </h3>
      {done ? <Content lines={3} /> : <Loading kind="panel" label="Reading helpers…" />}
    </section>
  </div>
);

/** A box with no height of its own: the loader holds a small minimum, taken away with it. */
const Free = () => (
  <div className="kt-panel" data-box="" style={{ margin: 16, padding: 12 }}>
    <section aria-label="Box" data-panel-root="">
      <h3 data-head="" style={{ margin: '0 0 8px' }}>
        Box
      </h3>
      {done ? <Content lines={2} /> : <Loading kind="panel" label="Reading the box…" />}
    </section>
  </div>
);

/**
 * The loader sits DEEPER than the panel's root: root column > list pane (the real `.fy-proc-listpane` class, which the loader's own
 * stylesheet knows) > loader. The pane is the part that waits; its middle is the middle of what the column leaves it.
 */
const Deep = () => (
  <div
    className="fy-panel"
    data-box=""
    style={{ display: 'flex', flexDirection: 'column', height: '70vh', padding: 8 }}
  >
    <div data-panel-root="" style={{ display: 'flex', flex: '1 1 0', flexDirection: 'column', minHeight: 0 }}>
      <h3 data-head="" style={{ margin: '0 0 8px' }}>
        Deeper
      </h3>
      <div className="fy-proc-listpane" data-pane="" style={{ flex: '1 1 0', overflow: 'auto' }}>
        {done ? <Content lines={3} /> : <Loading kind="panel" label="Loading processes…" />}
      </div>
    </div>
  </div>
);

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(which === 'free' ? <Free /> : which === 'deep' ? <Deep /> : <Side />);
