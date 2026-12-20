/**
 * The browser entry for "a chat of 2,000 messages stays smooth with a plugin changing its text": the REAL `Transcript` over
 * 1,000 user and 1,000 assistant messages, under a stand-in shell whose one plugin asks to post-process `ferret-message`, with a
 * bus that answers after a short wait (as a plugin frame does) and counts what it was asked.
 *
 *   ?plugin=on|off     whether the plugin is registered at all (the baseline)
 *   ?theme=<family>-<mode>
 *
 * `window.fyScene` reports `ready`, the bus's `asked` count and `answered` count, and `longTasks` (every task over 50 ms the
 * browser reported since the page began). The page scrolls itself on the test's say-so (`window.fyScene.scrollTo`).
 */

import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { chatReferenceSurface } from '../../../../../app/chat/reference-surface.ts';
import type { TranscriptEntry } from '../../../../../app/chat/transcript-entries.ts';
import { Transcript } from '../../../../../app/chat/transcript.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.style = 'studio';
document.documentElement.dataset.palette = 'studio';
document.documentElement.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
const pluginOn = params.get('plugin') !== 'off';
const COUNT = Number(params.get('rows') ?? '2000');

const longTasks: number[] = [];
new PerformanceObserver(list => {
  for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration));
}).observe({ type: 'longtask', buffered: true });

const state = { ready: false, asked: 0, answered: 0, longTasks, marked: 0 };
Object.assign(window, { fyScene: state });

const BODY = (index: number): string =>
  [
    `Message ${String(index)} says a few things in plain prose, with \`inline code\` and a [link](https://example.com/${String(index)}).`,
    '',
    `A second paragraph for row ${String(index)} that is long enough to wrap onto more than one line on a phone, so rows have real height.`,
    '',
    '```ts',
    `const row = ${String(index)};`,
    '```',
  ].join('\n');

const entries: TranscriptEntry[] = Array.from(
  { length: COUNT },
  (_, index): TranscriptEntry =>
    index % 2 === 0
      ? { id: `u${String(index)}`, kind: 'user', text: `Question ${String(index)}` }
      : { id: `a${String(index)}`, kind: 'assistant', text: BODY(index) },
);

const bus = {
  available: () => true,
  select: () => undefined,
  subscribe: () => () => undefined,
  version: () => 0,
  postProcess: async (_daemon: string, _plugin: string, _decl: string, text: string) => {
    state.asked += 1;
    await new Promise(resolve => setTimeout(resolve, 2));
    state.answered += 1;
    return [{ kind: 'text', text: text.toUpperCase() }];
  },
};
const plugin = {
  entry: { id: 'notes', state: 'running', version: '1', origin: 'built-in' },
  resolution: { kind: 'fetched', hash: 'h', code: 'x', from: 'daemon' },
  described: { title: 'notes', panels: [], hooks: { postProcessing: [{ id: 'tidy', on: 'ferret-message' }] } },
};
const shell = {
  runtime: {
    hooks: bus,
    loading: {
      subscribe: () => () => undefined,
      version: () => 0,
      plugins: () => (pluginOn ? [plugin] : []),
      slotOpen: () => false,
    },
    appHook: () => undefined,
    linkProvision: () => undefined,
    surfaces: [],
    subscribe: () => () => undefined,
    version: () => 0,
  },
  plan: { panels: () => [] },
  views: { screens: new Map() },
} as never;
const open = { kind: 'open' } as const;
const place = {
  daemon: 'daemon-h4',
  machine: 'm',
  online: true,
  authority: () => open,
  authorityOf: () => open,
  press: <T,>(act: () => Promise<T>) => act(),
} as never;
const surface = chatReferenceSurface({ daemonId: 'daemon-h4', ferretId: 'mvh4scene-5e7d0b1e' });

const root = document.getElementById('root');
if (root !== null) {
  createRoot(root).render(
    <ShellContext.Provider value={shell}>
      <WithViewPlace place={place}>
        <ReferenceSurfaceProvider surface={surface}>
          <div className="kt-chat-surface scene-chat">
            <div className="fy-chat-log">
              <div className="fy-chat-log__messages">
                <Transcript agentName="Zoe" daemonId="daemon-h4" entries={entries} sessionId="mvh4scene-5e7d0b1e" />
              </div>
            </div>
          </div>
        </ReferenceSurfaceProvider>
      </WithViewPlace>
    </ShellContext.Provider>,
  );
  const look = (): void => {
    if (document.querySelector('.dh-doc') !== null) state.ready = true;
    else setTimeout(look, 50);
  };
  look();
  Object.assign(state, {
    scrollTo: (fraction: number): void => {
      const log = document.querySelector<HTMLElement>('.fy-chat-log');
      if (log !== null) log.scrollTop = (log.scrollHeight - log.clientHeight) * fraction;
    },
    count: (): number => document.querySelectorAll('[data-plugin-processed]').length,
  });
}
