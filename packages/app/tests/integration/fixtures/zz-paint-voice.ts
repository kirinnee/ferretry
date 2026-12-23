/** SCRATCH: a fake voice machine for the real app's Voice mode (invented words, no speech engine). */
import { downUnit, PANEL_CLASS } from '../../../../plugins/voice/tests/support/app/stream-wire.ts';
import type { SocketListeners, TransportSocket } from '../../../src/client/transport.ts';

const words = (text: string, final: boolean, turn = 1) => ({
  turn,
  rev: final ? 2 : 1,
  offset: 0,
  total: text.length,
  text,
  final,
});
let machineTurn = 0;
const snap = (patch: Record<string, unknown>) => {
  machineTurn = Math.max(machineTurn, (patch.turn as number | undefined) ?? machineTurn);
  return downUnit({ turn: machineTurn, ...patch } as never, [], PANEL_CLASS);
};
export const voiceSocket = (listeners: SocketListeners): TransportSocket => {
  setTimeout(() => listeners.onOpen?.(), 100);
  let started = false;
  (window as unknown as { __voice: unknown }).__voice = {
    state: (state: string) => listeners.onFrame(snap({ state })),
    hearing: (text: string, turn = 1) =>
      listeners.onFrame(snap({ state: 'hearing', turn, words: words(text, false, turn) })),
    sent: (text: string, turn = 1) =>
      listeners.onFrame(
        snap({ state: 'listening', turn, words: words(text, true, turn), last: { turn, outcome: 'sent' } }),
      ),
  };
  return {
    send: (frame: string | Uint8Array) => {
      if (typeof frame !== 'string' || started) return;
      started = true;
      listeners.onFrame(snap({ state: 'loading' }));
      setTimeout(() => listeners.onFrame(snap({ state: 'listening' })), 150);
    },
    close: () => undefined,
  };
};
export const VOICE_ENGINE = {
  state: 'ready',
  machine: 'harbor-laptop',
  label: 'Parakeet TDT 0.6B v3 (int8) with Silero voice detection',
  sizeBytes: 698_905_830,
  doneBytes: 698_905_830,
  loaded: true,
};
