/**
 * The browser entry for "new messages reset what I was doing": the REAL `Transcript` fed by the REAL
 * `conversationEntries`, over a log whose window SLIDES — the newest `WINDOW` records of the session,
 * as the daemon's 200-tail does — so every appended message pushes the oldest one off the top.
 *
 * The session holds one assistant message with an interactive `html` block (a tab strip whose choice
 * lives inside the iframe) and a run of tool calls (a tool group). `window.__appendMessages(n)` lands
 * `n` new messages. Nothing here reads a network.
 *
 *   ?theme=<family>-<mode>
 */

import { ReferenceSurfaceProvider } from '@ferretry/app';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { logRow } from '../../../support/chat-log-rows.ts';
import { InstantSchema } from '@ferretry/std';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

declare global {
  interface Window {
    __appendMessages: (count: number) => void;
  }
}

const DAEMON = 'daemon-rerender';
const SESSION = 'mvrerend-5e7d0b1e';

/**
 * THE CHAT'S OWN REFERENCE SURFACE, as `session-chat-page.tsx` provides it. In 5.0 the `fy-render` fence is
 * Conversation's, handed to Markdown through this surface (`fyRenderFences`); a bare `Transcript` draws the block as an
 * ordinary code fence, so there would be no frame to interact with.
 */
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: SESSION });

const WINDOW = 14;
const INITIAL_TOTAL = 14;
const NOW = Date.UTC(2026, 9, 29, 12, 0, 0);

const clockAt = (second: number): string =>
  `10:${String(Math.floor(second / 60)).padStart(2, '0')}:${String(second % 60).padStart(2, '0')}`;

const record = (second: number, role: string, lines: readonly string[]): ChatLogRow =>
  logRow(second + 1, role === 'user' ? 'user' : 'assistant-text', lines.join('\n'), {
    at: InstantSchema.parse(new Date(NOW).toISOString().slice(0, 11) + clockAt(second) + '.000Z'),
  });

const toolCall = (second: number, name: string, input: string): ChatLogRow =>
  logRow(second + 1, 'tool-call', input, { tool: { name, id: `call:${second}` } });
const toolResult = (second: number): ChatLogRow =>
  logRow(second + 1, 'tool-result', 'ok', { tool: { name: '', id: `call:${second - 1}` } });

const AGENDA_PAGE = [
  '<style>',
  'body { font: 14px system-ui, sans-serif; margin: 0; padding: 12px; }',
  '.tabs { display: flex; gap: 8px; margin-bottom: 12px; }',
  'button { border: 1px solid #8884; border-radius: 6px; background: #fff; color: #222; padding: 6px 14px; cursor: pointer; }',
  'button[aria-pressed="true"] { background: #2b5cff; border-color: #2b5cff; color: #fff; font-weight: 600; }',
  '</style>',
  '<div class="tabs"><button aria-pressed="true" data-day="1">Day 1</button><button aria-pressed="false" data-day="2">Day 2</button><button aria-pressed="false" data-day="3">Day 3</button></div>',
  '<div id="agenda">Day 1 agenda: arrive in Lisbon, check in, walk the Alfama.</div>',
  '<script>',
  'const agendas = { 1: "Day 1 agenda: arrive in Lisbon, check in, walk the Alfama.", 2: "Day 2 agenda: Belem tower, pasteis de nata, sunset at the miradouro.", 3: "Day 3 agenda: day trip to Sintra and the Pena palace." };',
  'document.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {',
  '  document.querySelectorAll("button").forEach(o => o.setAttribute("aria-pressed", String(o === b)));',
  '  document.getElementById("agenda").textContent = agendas[b.dataset.day];',
  '}));',
  '</script>',
];

const AGENDA_MESSAGE = [
  'Here is the three-day agenda. Pick a day:',
  '',
  '```fy-render',
  'type: html',
  'alt: A three-day agenda with tabs',
  '---',
  ...AGENDA_PAGE,
  '```',
];

/** The session as it would read with no window at all: `total` records, the interesting ones in the middle. */
const fullLog = (total: number): readonly ChatLogRow[] => {
  const records: ChatLogRow[] = [];
  for (let second = 0; second < total; second++) {
    if (second === 8) records.push(record(second, 'assistant', AGENDA_MESSAGE));
    else if (second === 10) records.push(toolCall(second, 'Read', '{"path":"itinerary.md"}'));
    else if (second === 11) records.push(toolResult(second));
    else if (second === 12) records.push(toolCall(second, 'Grep', '{"pattern":"Sintra"}'));
    else if (second === 13) records.push(toolResult(second));
    else if (second % 2 === 0) records.push(record(second, 'user', [`question ${second}`]));
    else records.push(record(second, 'assistant', [`Here is answer ${second}.`]));
  }
  return records;
};

/** What the daemon's `logs()` returns: the newest `WINDOW` records. */
const windowAt = (total: number): readonly ChatLogRow[] => fullLog(total).slice(Math.max(0, total - WINDOW));

function Scene() {
  const [total, setTotal] = useState(INITIAL_TOTAL);
  useEffect(() => {
    window.__appendMessages = (count: number) => setTotal(current => current + count);
  }, []);
  const entries = useMemo(() => conversationEntries(windowAt(total)), [total]);
  return (
    <div className="scene-chat">
      <ReferenceSurfaceProvider surface={surface}>
        <Transcript agentName="Janella" daemonId={DAEMON} entries={entries} sessionId={SESSION} />
      </ReferenceSurfaceProvider>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
