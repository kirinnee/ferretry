/**
 * The smallest scene `visual-scene-helper.visual.test.ts` opens: one heading, an endless spinner and a 30 s fade.
 *
 *   ?late=<ms>   the content arrives after that long; until then the page shows its loading mark (`data-loading`)
 *   ?stuck=1     the content never arrives: the loading mark stays
 *   ?busy=1      an `aria-busy` region that never clears
 */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const style = document.createElement('style');
style.textContent =
  '@keyframes probe-spin{to{transform:rotate(360deg)}}@keyframes probe-fade{from{opacity:0}to{opacity:1}}' +
  '[data-probe-spinner]{animation:probe-spin 1s linear infinite;width:8px;height:8px}' +
  '[data-probe-fade]{animation:probe-fade 30s linear forwards}';
document.head.append(style);

const late = Number(params.get('late') ?? 0);
const stuck = params.get('stuck') === '1';

function Probe() {
  const [arrived, setArrived] = useState(late === 0 && !stuck);
  useEffect(() => {
    if (late > 0 && !stuck) {
      const timer = window.setTimeout(() => setArrived(true), late);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, []);
  return (
    <main data-probe>
      <h1>probe</h1>
      <div data-probe-spinner />
      {params.get('busy') === '1' ? <section aria-busy="true">working</section> : null}
      {arrived ? <p data-probe-content>the content</p> : <div data-loading="page">Loading…</div>}
      <p data-probe-fade>fades in</p>
    </main>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Probe />);
