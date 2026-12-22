/** The smallest scene `visual-scene-helper.visual.test.ts` opens: one heading, an endless spinner and a 30 s fade. */
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const style = document.createElement('style');
style.textContent =
  '@keyframes probe-spin{to{transform:rotate(360deg)}}@keyframes probe-fade{from{opacity:0}to{opacity:1}}' +
  '[data-probe-spinner]{animation:probe-spin 1s linear infinite;width:8px;height:8px}' +
  '[data-probe-fade]{animation:probe-fade 30s linear forwards}';
document.head.append(style);

createRoot(document.getElementById('root') as HTMLElement).render(
  <main data-probe>
    <h1>probe</h1>
    <div data-probe-spinner />
    <p data-probe-fade>fades in</p>
  </main>,
);
