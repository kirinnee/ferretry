/**
 * The browser entry for "a page that asks for illustrations draws what its narrower door allows": Conversation's own view
 * (`ProvidedProse`, `illustrations`) over a topic-tab-like text, with a reference surface that holds NO door of its own (what
 * `WorkProse` hands it). The text holds the blocks a page draws (a `mermaid` fence, a chart, an svg) and the ones it must leave
 * as code (a scripted `html` block, an https picture, a map, a task pointer). Nothing here reads a network.
 *
 *   ?theme=<family>-<mode>
 */

import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { ProvidedProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';

const FENCE = '`'.repeat(3);
const SQUARE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" rx="8" fill="#2b5cff"/></svg>';

const block = (...lines: readonly string[]): string => [`${FENCE}fy-render`, ...lines, FENCE, ''].join('\n');

const PAGE = [
  '## Costs',
  '',
  'The flow, then the numbers:',
  '',
  [
    `${FENCE}mermaid`,
    'flowchart TB',
    '  A[Request] --> B{Cached?}',
    '  B -->|yes| C[Serve]',
    '  B -->|no| D[Fetch]',
    FENCE,
    '',
  ].join('\n'),
  block('type: chart', 'alt: Cost by day', '---', '{kind: bar, x: [Mon, Tue], series: [{name: Cost, data: [2, 3]}]}'),
  block('type: svg', 'alt: A blue banner', '---', SQUARE),
  'These stay code on a page:',
  '',
  block('type: html', 'alt: A toy', '---', '<button id="t">x</button><script>t.onclick=()=>1</script>'),
  block('type: image', 'alt: A tracker', 'src: https://tracker.invalid/p.png', '---'),
  block('type: map', 'alt: A place', '---', '{center: [52.5, 13.4], zoom: 10}'),
  block('type: task', 'alt: A task', '---', '&F12'),
].join('\n');

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <ReferenceSurfaceProvider surface={{}}>
      <div className="scene-chat">
        <ProvidedProse illustrations text={PAGE} />
      </div>
    </ReferenceSurfaceProvider>,
  );
