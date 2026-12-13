/**
 * The chat around voice mode's two machine messages: the REAL `Transcript` over the REAL `placeLedgerRows`, fed the daemon's log
 * (the entry and exit messages as the user channel records them, a reply between) and the send ledger's records for them (both
 * just delivered, as the machine sent them: the moment the send ledger still draws a delivered send). Each must be ONE quiet chip row — never a bubble of the person's with ticks beside it.
 * `?theme=<family>-<mode>`.
 */
import { createRoot } from 'react-dom/client';
import { transcriptEntriesFromLog } from '../../../../app/chat/chat-refresh.ts';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const SESSION = 'mvquiet0-5e7d0b1e';
const daemon = daemonConnection('daemon-quiet');
const T = Date.now() - 40_000;
const clock = (at: number): string => new Date(at).toISOString().slice(11, 19);
const line = (at: number, role: string, text: string): string => `[${clock(at)}] ${role}/message: ${text}`;

const ENTRY = '(voice mode on) Speak a short reply first. I am not looking at the screen.';
const EXIT =
  '(voice mode off) Voice mode is over: stop writing <voice> lines and answer in normal text from now on. No reply is needed to this message.';

const log = [
  line(T, 'user', 'Please read the turn file.'),
  line(T + 5_000, 'assistant', 'Done: I read it and replied with the single word OK.'),
  line(T + 10_000, 'user', ENTRY),
  line(T + 15_000, 'assistant', 'All done, the reply was just OK.'),
  line(T + 30_000, 'user', EXIT),
].join('\n');

const delivered = (sendId: string, message: string, at: number): LedgerSendRecord => ({
  sendId,
  acceptedAt: new Date(at).toISOString(),
  fateAt: new Date(at + 600).toISOString(),
  message,
  attachmentIds: [],
  path: 'direct',
  fate: 'delivered',
});
const sends = [delivered('voice-on:s', ENTRY, T + 10_000), delivered('voice-off:s', EXIT, T + 30_000)];

const entries = placeLedgerRows(transcriptEntriesFromLog(log, Date.now() + 60_000), sends, Date.now());
const answered = async (): Promise<boolean> => true;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="scene-chat">
    <Transcript
      agentName="Janella"
      daemonId={daemon.daemonId}
      entries={entries}
      onCancel={answered}
      onRetry={answered}
      onSubmit={answered}
      sessionId={SESSION}
    />
  </div>,
);
