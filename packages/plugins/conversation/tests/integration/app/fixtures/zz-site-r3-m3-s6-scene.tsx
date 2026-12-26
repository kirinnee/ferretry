/** THROWAWAY (website pictures): segment 6 MAIN, round 3. The REAL chat Transcript (a request and the ferret's answer: the plugin is approved and runs) and, under it, the REAL sealed plugin frame running a small game panel: the app's own order on a narrow window. The box that holds the two is mine (no padding of its own: the chat's own gutter and the frame's own padding are the air); both parts are the app's own. */
import { ReferenceSurfaceProvider, swatchAttributes } from '@ferretry/app';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { InstantSchema } from '@ferretry/std';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { useFramePaint } from '../../../../../../app/src/loading/panels.tsx';
import { PluginFrame } from '../../../../../../app/src/loading/plugin-frame.tsx';
import { DaemonWall } from '../../../../../../app/src/loading/wall.ts';
import { logRow } from '../../../support/chat-log-rows.ts';

const params = new URLSearchParams(window.location.search);
const name = params.get('theme') ?? 'studio-light';
const html = document.documentElement;
const { 'data-style': style, 'data-palette': palette, 'data-mode': mode } = swatchAttributes(name);
html.setAttribute('data-style', style);
html.setAttribute('data-palette', palette);
html.setAttribute('data-mode', mode);
html.setAttribute('data-theme', name);

const DAEMON = 'daemon-site';
const SESSION = 'mvsite06-5e7d0b1e';
const surface = chatReferenceSurface({ daemonId: DAEMON, ferretId: SESSION });
const at = (minute: number) => InstantSchema.parse(`2026-10-29T10:${String(minute).padStart(2, '0')}:00.000Z`);
const rows: readonly ChatLogRow[] = [
  logRow(1, 'user', 'Can you make me a little game to play?', { at: at(2) }),
  logRow(2, 'assistant-text', 'Done. The tic-tac-toe panel is approved and open under this chat.', { at: at(4) }),
];
const entries = conversationEntries(rows);
const WALL = new DaemonWall('ws', { request: async () => ({ status: 200, body: {} }), listen: () => () => undefined });

function Game() {
  const [source, setSource] = useState<string | undefined>(undefined);
  const [height, setHeight] = useState(120);
  const paint = useFramePaint();
  useEffect(() => {
    void fetch('/game-half.js')
      .then(response => response.text())
      .then(setSource);
  }, []);
  return source === undefined ? null : (
    <PluginFrame
      height={Math.min(600, Math.max(40, height))}
      mode="mount"
      onFailed={() => undefined}
      onResize={setHeight}
      paint={paint}
      pluginId="tic-tac-toe"
      source={source}
      title="tic-tac-toe game"
      view={{ section: 'panels', id: 'game', props: {} }}
      wall={WALL}
    />
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="scene-s6" data-piece="">
    <div className="scene-chat">
      <ReferenceSurfaceProvider surface={surface}>
        <Transcript agentName="Kai" daemonId={DAEMON} entries={entries} sessionId={SESSION} />
      </ReferenceSurfaceProvider>
    </div>
    <div className="scene-panel">
      <Game />
    </div>
  </div>,
);
