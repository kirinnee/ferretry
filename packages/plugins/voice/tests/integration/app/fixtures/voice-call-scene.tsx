/**
 * THE VOICE CALL ACROSS PAGES, over a fake machine: the call host in a stand-in of the frame's status strip, and a stand-in
 * chat (the real composer classes around a textarea) with voice's composer panel and Talk group. `?away=1` draws another
 * page instead of the call's chat, so the call bar shows. `window.__hear(patch)` hands the page one snapshot of the
 * machine. No audio and no microphone exist here.
 */
import type { PluginSocketListeners } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import '../../../support/app/hold-chips.ts';
import type { StreamSnapshot } from '../../../../contract/index.ts';
import { createCallBoard } from '../../../../app/features/call/call-board.ts';
import { CallHost } from '../../../../app/features/call/call-host.tsx';
import { createVoiceModeStore } from '../../../../app/lib/voice-mode/voice-mode-store.ts';
import { voiceSurfaces } from '../../../../app/surfaces.tsx';
import { replyUnit } from '../../../support/app/stream-wire.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const FERRET = 'mxwj6wnn-7581a184';

let deliver: ((frame: Uint8Array) => void) | undefined;
(window as unknown as { __hear: (patch: Partial<StreamSnapshot>) => void }).__hear = patch =>
  deliver?.(replyUnit({ nonce: 'eeeeeeeeeeeeeeee', reply: 'ready', ...patch }));

const client = {
  call: async () => ({}),
  socket: (_route: string, _params: unknown, listeners: PluginSocketListeners) => {
    deliver = listeners.onFrame;
    setTimeout(() => listeners.onOpen?.(), 20);
    return { send: () => undefined, close: () => undefined };
  },
};
const board = createCallBoard(createVoiceModeStore());
const surfaces = voiceSurfaces(client as never, { board });
const session = {
  createMic: () => ({ start: async () => undefined, setMuted: () => undefined, stop: () => undefined }),
  createPlayer: () => ({
    play: () => undefined,
    stop: () => undefined,
    position: () => undefined,
    remainingMs: () => 0,
    close: () => undefined,
  }),
};
board.seat(FERRET, { daemon: '', client: client as never });
setTimeout(() => board.voiceMode.start(FERRET, 'Studio Mac'), 50);

const composer = (
  <div className="fy-composer" data-fake-composer="" style={{ display: 'flex', flexDirection: 'row' }}>
    <textarea aria-label="Message" defaultValue="half a thought" style={{ flex: 1, minWidth: 0 }} />
    <surfaces.VoiceModeButtonPanel subject={FERRET} />
  </div>
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="fy-body" style={{ display: 'flex', flexDirection: 'column', inset: 0, position: 'fixed' }}>
    <div className="fy-status">
      <CallHost board={board} daemon="" session={session} />
    </div>
    <main style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: 16 }}>
      <p>Ferret: I fixed the login redirect. The page you were on is kept now.</p>
    </main>
    <div className="fy-chat-input">
      <div className="fy-chat-input__column">
        {params.get('away') === '1' ? (
          <div className="fy-composer" data-fake-composer="">
            <textarea aria-label="Message" style={{ width: '100%' }} />
          </div>
        ) : (
          <surfaces.VoiceModePanel fallback={composer} subject={FERRET} turn={{ state: 'your-turn', live: true }} />
        )}
      </div>
    </div>
  </div>,
);
