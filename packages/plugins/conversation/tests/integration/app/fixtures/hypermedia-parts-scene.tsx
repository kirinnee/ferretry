/**
 * The browser entry for "every Durian part draws inside an assistant message, under the app's real policy": the REAL
 * `Transcript` over ONE fake assistant message whose text is the page's own `?fixture=<name>` (fetched from the test's
 * server, so a message is never baked into the bundle), with the chat's own reference surface.
 *
 *   ?fixture=<name>   a Durian fixture, `format/<file>` or `hostile/<file>`, as the server names it
 *   ?text=<message>   the message itself, instead of a fixture
 *   ?composer=1       a box of the composer's kind under the conversation, as a chat has one
 *   ?theme=<family>-<mode>
 *   ?palette=<id>     the palette (default `studio`)
 *
 * `window.fyLetters(text)` shows the text as three letters instead: one received, one sent, one that came through a file.
 *
 * It reports `window.fyPartsReady = true` once the message is on the page (read by the worker, or shown as the text it is). Nothing here reads a network but its own origin.
 */

import { ReferenceSurfaceProvider } from '@ferretry/app';
import { turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { createRoot } from 'react-dom/client';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { readMessage } from '../../../../app/hypermedia/parse-message.ts';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') ?? 'studio-light';
// The look the app reads is three root attributes (the shell's own pre-paint sets them); this scene is Indigo (`studio`) in
// the asked mode. (`data-theme` is kept for the stale watchers that still read it.)
document.documentElement.dataset.theme = theme;
document.documentElement.dataset.style = 'studio';
document.documentElement.dataset.palette = params.get('palette') ?? 'studio';
document.documentElement.dataset.mode = theme.endsWith('dark') ? 'dark' : 'light';

const entriesOf = (text: string): readonly TranscriptEntry[] => [
  { id: 'u1', kind: 'user', text: 'Show me.' },
  { id: 'a1', kind: 'assistant', text },
];

const surface = chatReferenceSurface({ daemonId: 'daemon-h4', ferretId: 'mvh4scene-5e7d0b1e' });

const PATH = '/home/me/.ferretry/state/sessions/s1/turns/turn-008.md';
const AT = Date.UTC(2026, 9, 18, 2, 45, 0);
const lettersOf = (text: string): readonly TranscriptEntry[] =>
  [
    { id: 'p1', kind: 'user', text, at: AT, peer: { name: 'torrey', kind: 'message' } },
    {
      id: 'sent:k1',
      kind: 'tool',
      text: 'sent to tanna',
      at: AT,
      tools: [{ key: 'k1', use: { name: 'Bash', input: { command: 'fy send tanna' } }, result: { text: 'delivered' } }],
      sent: { to: 'tanna', body: text, ask: false, state: 'delivered' },
    },
    {
      id: 'p2',
      kind: 'user',
      text: turnFileInstruction(PATH),
      at: AT,
      send: { from: 'mvtorrey-1', fromName: 'torrey', replyExpected: false },
      handoff: { kind: 'turn', name: 'turn-008', turn: 8, path: PATH },
    },
  ] as unknown as readonly TranscriptEntry[];
/** What the file of the third letter holds. */
const filed = (text: string): HandoffSource => ({
  daemon: daemonConnection('letters'),
  sessionId: `s${String(text.length)}`,
  read: async () => ({ name: 'turn-008', message: text, attachments: [] }),
});

const view = (text: string, entries = entriesOf(text)) => (
  <ReferenceSurfaceProvider surface={surface}>
    <div className="kt-chat-surface scene-chat">
      <div className="fy-chat-log">
        <div className="fy-chat-log__messages">
          <Transcript agentName="Zoe" daemonId="daemon-h4" entries={entries} sessionId="mvh4scene-5e7d0b1e" />
        </div>
      </div>
      {params.get('composer') === null ? null : (
        <div className="fy-composer" style={{ padding: 12 }}>
          <textarea aria-label="Message" rows={5} />
        </div>
      )}
    </div>
  </ReferenceSurfaceProvider>
);

const root = document.getElementById('root');
const fixture = params.get('fixture');
if (root !== null) {
  const app = createRoot(root);
  Object.assign(window, {
    fyStream: (text: string) => app.render(view(text)),
    fyLetters: (text: string) =>
      app.render(<HandoffSourceProvider source={filed(text)}>{view(text, lettersOf(text))}</HandoffSourceProvider>),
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
