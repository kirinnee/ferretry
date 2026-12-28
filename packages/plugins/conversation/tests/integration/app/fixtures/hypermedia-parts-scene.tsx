/**
 * The browser entry for "every Durian part draws inside an assistant message, under the app's real policy": the REAL
 * `Transcript` over ONE fake assistant message whose text is the page's own `?fixture=<name>` (fetched from the test's
 * server, so a message is never baked into the bundle), with the chat's own reference surface.
 *
 *   ?fixture=<name>   a Durian fixture, `format/<file>` or `hostile/<file>`, as the server names it
 *   ?text=<message>   the message itself, instead of a fixture
 *   ?page=1           instead of a message: ONE PAGE that asks to draw (a topic or agenda tab: `ProvidedProse` with `illustrations` over a
 *                     reference surface that holds no door), with the blocks a page draws and the ones it leaves as code
 *   ?theme=<family>-<mode>
 *   ?palette=<id>     the palette (default `studio`)
 *
 * It reports `window.fyPartsReady = true` once the message is on the page (read by the worker, or shown as the text it is). Nothing here reads a network but its own origin.
 */

import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { ProvidedProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { readMessage } from '../../../../app/hypermedia/parse-message.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
// The look the app reads is three root attributes (the shell's own pre-paint sets them); this scene is Indigo (`studio`) in
// the asked mode. (`data-theme` is kept for the stale watchers that still read it.)
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.style = 'studio';
document.documentElement.dataset.palette = params.get('palette') ?? 'studio';
document.documentElement.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';

const FENCE = '`'.repeat(3);
const SQUARE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" rx="8" fill="#2b5cff"/></svg>';

const block = (...lines: readonly string[]): string => [`${FENCE}fy-render`, ...lines, FENCE, ''].join('\n');

const PAGE_TEXT = [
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

const entriesOf = (text: string): readonly TranscriptEntry[] => [
  { id: 'u1', kind: 'user', text: 'Show me.' },
  { id: 'a1', kind: 'assistant', text },
];

const surface = chatReferenceSurface({ daemonId: 'daemon-h4', ferretId: 'mvh4scene-5e7d0b1e' });

const view = (text: string) => (
  <ReferenceSurfaceProvider surface={surface}>
    <div className="kt-chat-surface scene-chat">
      <div className="fy-chat-log">
        <div className="fy-chat-log__messages">
          <Transcript agentName="Zoe" daemonId="daemon-h4" entries={entriesOf(text)} sessionId="mvh4scene-5e7d0b1e" />
        </div>
      </div>
    </div>
  </ReferenceSurfaceProvider>
);

const root = document.getElementById('root');
const fixture = params.get('fixture');
if (root !== null && params.get('page') === '1') {
  createRoot(root).render(
    <ReferenceSurfaceProvider surface={{}}>
      <div className="scene-chat">
        <ProvidedProse illustrations text={PAGE_TEXT} />
      </div>
    </ReferenceSurfaceProvider>,
  );
  Object.assign(window, { fyPartsReady: true });
} else if (root !== null) {
  const app = createRoot(root);
  Object.assign(window, {
    fyStream: (text: string) => app.render(view(text)),
    /** The milliseconds the main thread spends reading one message (the parse, before anything draws). */
    fyRead: (text: string): number => {
      const started = performance.now();
      readMessage(text, 'read-');
      return performance.now() - started;
    },
  });
  const literal = params.get('text');
  const text =
    literal !== null
      ? Promise.resolve(literal)
      : fixture === null
        ? Promise.resolve('')
        : fetch(`/fixture/${fixture}`).then(response => response.text());
  void text.then(body => {
    app.render(view(body));
    // The message is read in the Durian worker (r12 H11), so it is on the page a moment after it is rendered: ready is when it
    // is a document or says why it is not (a message over the author's cap is plain text with no note: the deadline covers it).
    const deadline = performance.now() + 10_000;
    const look = (): void => {
      if (document.querySelector('.dh-doc, [data-fy-plain-note]') !== null || performance.now() > deadline)
        Object.assign(window, { fyPartsReady: true });
      else setTimeout(look, 20);
    };
    look();
  });
}
