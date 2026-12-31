/** Durian's diff viewer alone on a page: `window.fyDiff(before, after)` draws one change and answers with the milliseconds until it was on the page. */
import '../../../src/security/zod-jitless.ts';
import { StrictMode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import MarkdownDiff from '../../../../plugins/conversation/app/hypermedia/md-diff.tsx';
import '../../../src/styles/index.css';

const root = createRoot(document.getElementById('root') as HTMLElement);
let drawing = 0;
Object.assign(window, {
  fyDiff: (oldText: string, newText: string): number => {
    const started = performance.now();
    drawing += 1;
    flushSync(() =>
      root.render(
        <StrictMode key={drawing}>
          <MarkdownDiff
            fallback={<p data-own-view="">our own view</p>}
            newText={newText}
            oldText={oldText}
            trust="stranger"
          />
        </StrictMode>,
      ),
    );
    return performance.now() - started;
  },
  fyDiffReady: true,
});
