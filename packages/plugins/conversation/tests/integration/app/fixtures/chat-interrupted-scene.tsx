/**
 * The browser entry for a ferret whose turn a daemon restart cut off: the real `Transcript`, with no turn working, and the `live`
 * frame the daemon sends for it (`interrupted`, the sentence as its verb). `?style=<studio|neumorphism>&mode=<light|dark>`.
 */
import { createRoot } from 'react-dom/client';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
html.dataset.style = params.get('style') ?? 'studio';
html.dataset.palette = 'studio';
html.dataset.mode = mode;
html.dataset.theme = `studio-${mode}`;

const daemon = daemonConnection('daemon-chat');
const NOW = Date.now();
const MINUTE = 60_000;
const SENTENCE = 'the daemon restarted while this turn was running; it was not finished';

const entries: TranscriptEntry[] = [
  { id: 'u1', kind: 'user', text: 'Please run the long migration and tell me when it is done.', at: NOW - 6 * MINUTE },
  {
    id: 'a1',
    kind: 'assistant',
    text: 'Starting the migration now. I will report each batch as it finishes.',
    at: NOW - 5 * MINUTE,
  },
];

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="scene-chat">
    <Transcript
      agentName="Janella"
      daemonId={daemon.daemonId}
      entries={entries}
      live={{ sessionId: 'mvchat01-5e7d0b1e', at: new Date(NOW).toISOString(), verb: SENTENCE, interrupted: true }}
      sessionId="mvchat01-5e7d0b1e"
      turnStartedAt={null}
    />
  </div>,
);
