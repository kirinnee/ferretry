/**
 * The browser entry for "a chat of 2,000 messages stays smooth with a plugin changing its text": the REAL `Transcript` over
 * 1,000 user and 1,000 assistant messages, under a stand-in shell whose one plugin asks to post-process `ferret-message`, with a
 * bus that answers after a short wait (as a plugin frame does) and counts what it was asked.
 *
 *   ?plugin=on|off     whether the plugin is registered at all (the baseline)
 *   ?scene=notice      instead of the chat, ONE OPEN NOTICE of the agenda: a stand-in card (title, a "Got it" button) around the
 *                      REAL `ProvidedProse` the agenda draws a description with, the plugin asking for `agenda-text`
 *   ?theme=<family>-<mode>
 *
 * `window.fyScene` reports `ready`, the bus's `asked` count and `answered` count, and `longTasks` (every task over 50 ms the
 * browser reported since the page began). The test scrolls the REAL scroller (`.fy-transcript`, the element the transcript window listens on) with real wheel input; `window.fyScene.scroller()` reports where it is.
 */

import { ReferenceSurfaceProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { ShellContext, WithViewPlace } from '@ferretry/app/testing';
import { chatReferenceSurface } from '../../../../../app/chat/reference-surface.ts';
import type { TranscriptEntry } from '../../../../../app/chat/transcript-entries.ts';
import { Transcript } from '../../../../../app/chat/transcript.tsx';
import { ProvidedProse } from '../../../../../app/hypermedia/hypermedia-prose.tsx';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.style = 'studio';
document.documentElement.dataset.palette = 'studio';
document.documentElement.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';
const pluginOn = params.get('plugin') !== 'off';
const notice = params.get('scene') === 'notice';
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
  described: {
    title: 'notes',
    panels: [],
    hooks: { postProcessing: [{ id: 'tidy', on: notice ? 'agenda-text' : 'ferret-message' }] },
  },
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
          {notice ? (
            <main
              className="fy-ask-page"
              data-notice-scene=""
              style={{ boxSizing: 'border-box', margin: '0 auto', maxWidth: 560, padding: 16 }}
            >
              <h1 className="fy-ask-page__title">The build finished</h1>
              <p className="fy-ask-page__meta">A12 · from Zoe · 2 min ago</p>
              <section data-ask-why="">
                <ProvidedProse
                  postProcessing="agenda-text"
                  text={
                    'The nightly build finished with **no failures**. See the [run](https://example.com/run/42) for details.\n\nNothing needs doing.'
                  }
                />
              </section>
              <button className="kt-btn" style={{ minHeight: 44 }} type="button">
                Got it
              </button>
            </main>
          ) : (
            <div className="kt-chat-surface scene-chat">
              <div className="fy-chat-log">
                <div className="fy-chat-log__messages">
                  <Transcript agentName="Zoe" daemonId="daemon-h4" entries={entries} sessionId="mvh4scene-5e7d0b1e" />
                </div>
              </div>
            </div>
          )}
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
    scroller: (): { top: number; max: number; height: number } => {
      const scroller = document.querySelector<HTMLElement>('.fy-transcript');
      if (scroller === null) return { top: 0, max: 0, height: 0 };
      return {
        top: scroller.scrollTop,
        max: scroller.scrollHeight - scroller.clientHeight,
        height: scroller.clientHeight,
      };
    },
    count: (): number => document.querySelectorAll('[data-plugin-processed]').length,
  });
}
