/**
 * The browser entry for "the working line's busy mark spins in place": the REAL `LiveActivityLine` (verb, clock, token
 * counts, the theme's busy mark) in the chat's own stylesheet, under any style pack.
 *
 *   ?style=<pack>   (default studio)   ?mode=<light|dark>   ?motion=reduced
 */
import { createRoot } from 'react-dom/client';
import { LiveActivityLine } from '../../../../app/transcript/live-activity.tsx';
import '../../../../app/chat/chat.css';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.setAttribute('data-style', params.get('style') ?? 'studio');
html.setAttribute('data-palette', 'studio');
html.setAttribute('data-mode', params.get('mode') === 'dark' ? 'dark' : 'light');
if (params.get('motion') === 'reduced') html.dataset.motion = 'reduced';

createRoot(document.getElementById('root') as HTMLElement).render(
  <div style={{ padding: 24, maxWidth: 420 }}>
    <LiveActivityLine
      activity={null}
      live={{ verb: 'Cultivating', inputTokens: 272_000, outputTokens: 441 } as never}
      turnStartedAt={new Date(Date.now() - 14_000).toISOString()}
    />
  </div>,
);
