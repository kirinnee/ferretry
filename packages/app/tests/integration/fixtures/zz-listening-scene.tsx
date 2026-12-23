import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../src/styles/index.css';
import '../../../src/ui/design-system.css';
import '../../../../plugins/voice/app/features/call/call.css';
import { ScreenHrefProvider } from '../../../src/index.ts';
import { RouterProvider } from '../../../src/testing/index.ts';
import { CallBar } from '../../../../plugins/voice/app/features/call/call-bar.tsx';
import { createCallBoard } from '../../../../plugins/voice/app/features/call/call-board.ts';
import { TalkToTest } from '../../../../plugins/voice/app/features/settings/talk-to-test.tsx';
import { ReadAloudProvider } from '../../../../plugins/voice/app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../plugins/voice/app/lib/voice-chat/read-aloud.ts';
import { statusSentence, MIC_STARTING_SENTENCE } from '../../../../plugins/voice/app/lib/voice-mode/status-sentence.ts';
import { createVoiceModeStore } from '../../../../plugins/voice/app/lib/voice-mode/voice-mode-store.ts';

const p = new URLSearchParams(window.location.search);
for (const k of ['style', 'palette', 'mode']) document.documentElement.setAttribute(`data-${k}`, p.get(k) ?? '');
const reader = createReadAloud({ speaker: { supported: true, voices: () => [], unlock: () => undefined, speak: () => undefined, stop: () => undefined }, language: () => 'en-US' });
const bar = (id: string, status: object, muted = false) => {
  const store = createVoiceModeStore();
  store.start(id, 'desk');
  store.setStatus?.(id, status as never);
  if (muted) store.setMuted(id, true);
  return <CallBar board={createCallBoard(store)} call={{ ferretId: id, daemon: 'desk', client: {} as never }} key={id} />;
};
const mic = { start: async () => undefined, setMuted: () => undefined, stop: () => undefined };
const client = { socket: (_r: string, _p: unknown, l: { onOpen?: () => void }) => { setTimeout(() => l.onOpen?.(), 5); return { send: () => undefined, close: () => undefined }; } };
const Page = () => {
  const [on, setOn] = useState(false);
  useEffect(() => { (document.querySelector('[data-voice-talk-to-test] button') as HTMLButtonElement | null)?.click(); setTimeout(() => setOn(true), 300); }, []);
  return (
    <main data-ready={on ? '' : undefined} style={{ display: 'grid', gap: 16, padding: '16px 0' }}>
      {bar('mxzie91e-3429bd99', { state: 'loading', voice: 'none', sentence: MIC_STARTING_SENTENCE, micStarting: true })}
      {bar('mxy76udx-f86bf4a8', { state: 'listening', voice: 'none', sentence: 'Listening' })}
      {bar('mxytgb2g-46cc7f25', { state: 'muted', voice: 'none', sentence: 'Muted' }, true)}
      <div style={{ padding: '0 16px' }}><TalkToTest client={client as never} createMic={() => mic} machine="desk" /></div>
    </main>
  );
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider><ScreenHrefProvider href={() => '/x'}><ReadAloudProvider controller={reader}><Page /></ReadAloudProvider></ScreenHrefProvider></RouterProvider>,
);
void statusSentence;
