/**
 * THROWAWAY (never merged), for the website: Kai's chat with its TOPIC tab open, as the real app draws it on a phone: the REAL ferret workspace
 * (`FerretWorkspace`: the row of chips over the chat, one tab on show at a time) with the REAL Topic panel of the Topics plugin in the slot the
 * workspace offers (`ferret.side`), over a scripted machine. MADE-UP topics only.
 *
 *   ?theme=studio-light|studio-dark
 *
 * Round 4 (base 6e391bc0d5): topics are a tab beside the chat of a ferret, no longer a list in the Agenda. The chip is opened in the test
 * the way a person does (a press on it). While the Topic tab is on show the chat is hidden, as the real workspace hides it.
 */
import { FerretWorkspace } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing/router';
import { WithSlotPanels } from '@ferretry/app/testing/settings-shell';
import { createRoot } from 'react-dom/client';
import { createFerretTopicPanel } from '../../../../../topics/app/views/ferret-topic-panel.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
const html = document.documentElement;
html.dataset.style = 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
html.dataset.theme = theme;
const fill = document.createElement('style');
fill.textContent = 'html, body, #root { height: 100%; margin: 0; }';
document.head.append(fill);

const DAEMON = 'fy_daemon_scene';
const KAI = 'kai';
const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

/** One story, Thursday Oct 29: the five topics Kai leads, newest started first (25 min, 1 h, 3 h, 10 h, 2 days ago). */
const TOPICS = [
  { id: 'A40', title: 'Invoice CSV export', at: ago(25), from: KAI },
  { id: 'A45', title: 'Yearly invoice report', at: ago(60), from: KAI },
  { id: 'A43', title: 'Release 2.0', at: ago(180), from: KAI },
  { id: 'A44', title: 'Login budgets', at: ago(600), from: KAI },
  { id: 'A41', title: 'Move billing to new database', at: ago(2900), from: KAI },
];

const client = {
  call: async (route: string, init?: { query?: Record<string, string> }) => {
    if (route === 'GET /v1/topics') {
      const earlier = init?.query?.state === 'archived';
      return { rows: earlier ? [] : TOPICS, next: null };
    }
    throw Object.assign(new Error('refused'), { status: 404, code: 'refused' });
  },
  subscribe: () => () => undefined,
};

/** The real panel, built the way the registry builds it (over this machine's client). */
const TopicPanel = createFerretTopicPanel(client as never);

const root = document.getElementById('root');
if (root === null) throw new Error('no root');
createRoot(root).render(
  <RouterProvider screens={[]}>
    <WithSlotPanels slots={{ 'ferret.side': [{ plugin: 'topics', id: 'topic', view: TopicPanel }] }}>
      {/* The 12 px above the chip row are the picture's air (plain page). */}
      <div data-site="topics" style={{ display: 'flex', flexDirection: 'column', height: '100%', paddingTop: 12 }}>
        <FerretWorkspace
          canControl={false}
          chat={<div data-site-chat="" style={{ flex: '1 1 auto' }} />}
          daemon={DAEMON}
          subject={KAI}
        />
      </div>
    </WithSlotPanels>
  </RouterProvider>,
);
