/** THROWAWAY scene: three call bars (listening, muted, a long name) under the real stylesheet. ?theme=studio-light | ?style=paint&palette=watercolour&mode=dark */
import { ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { CallBar } from '../../../../app/features/call/call-bar.tsx';
import { createCallBoard } from '../../../../app/features/call/call-board.ts';
import { ReadAloudProvider } from '../../../../app/hooks/use-read-aloud.ts';
import { createReadAloud } from '../../../../app/lib/voice-chat/read-aloud.ts';
import { createVoiceModeStore } from '../../../../app/lib/voice-mode/voice-mode-store.ts';

const params = new URLSearchParams(window.location.search);
const root = document.documentElement;
if (params.has('style')) {
  root.setAttribute('data-style', params.get('style') ?? 'studio');
  root.setAttribute('data-palette', params.get('palette') ?? 'studio');
  root.setAttribute('data-mode', params.get('mode') ?? 'light');
} else root.dataset.theme = params.get('theme') ?? 'studio-light';

const reader = createReadAloud({
  speaker: { speak: () => undefined, cancel: () => undefined } as never,
  language: () => 'en-US',
});

const rows = [
  { id: 'mwbn0003-5e55c4ee', facts: { name: 'jaydin', title: 'Fix the call bar' }, muted: false, label: 'Listening' },
  { id: 'mxyoc5zj-385cf293', facts: { name: 'jaydin', title: 'Fix the call bar' }, muted: true, label: 'Muted' },
  {
    id: 'mxy76udx-f86bf4a8',
    facts: { name: 'quartermaster-of-the-long-names', title: 'x' },
    muted: true,
    label: 'Muted, long name',
  },
];

const bars = rows.map(row => {
  const board = createCallBoard(createVoiceModeStore());
  const client = {
    call: async () => row.facts,
    socket: () => ({ send: () => undefined, close: () => undefined }),
  } as never;
  board.seat(row.id, { daemon: 'd', client });
  board.voiceMode.start(row.id, 'desk');
  if (row.muted) board.voiceMode.setMuted(row.id, true);
  return { row, board, call: { ferretId: row.id, daemon: 'd', client } };
});

createRoot(document.body.appendChild(document.createElement('div'))).render(
  <ReadAloudProvider controller={reader}>
    <ScreenHrefProvider href={() => '/x'}>
      <div data-stage="" style={{ background: 'var(--bg, #fff)', padding: 8, width: '100%' }}>
        {bars.map(({ row, board, call }) => (
          <div key={row.id} style={{ marginBottom: 12 }}>
            <p style={{ font: '12px sans-serif', margin: '0 0 4px', color: 'var(--muted, #666)' }}>{row.label}</p>
            <CallBar board={board} call={call} />
          </div>
        ))}
      </div>
    </ScreenHrefProvider>
  </ReadAloudProvider>,
);
