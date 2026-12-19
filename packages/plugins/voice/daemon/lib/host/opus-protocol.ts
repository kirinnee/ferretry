import type { LinkClass } from '../../../contract/index.ts';

/**
 * WHAT THE DAEMON AND THE VOICE HOST'S OPUS PROGRAM SAY TO EACH OTHER (V-2). One channel serves one stream: its worker holds that
 * stream's encoder and decoder (libopus, WebAssembly, constant bitrate), so the daemon's thread never decodes or encodes a sound.
 * Audio crosses as bytes: samples are 16-bit little-endian, packets are the unit's own bytes laid end to end (`lengths` cuts them).
 */
export type OpusRequest =
  | { readonly id: number; readonly kind: 'opus.open'; readonly class: LinkClass }
  /** Packets of the uplink, in order; answered with the samples they decode to (640 for each 40 ms packet). */
  | {
      readonly id: number;
      readonly kind: 'opus.decode';
      readonly packets: Uint8Array;
      readonly lengths: readonly number[];
    }
  /** Whole 40 ms frames of samples (the caller pads the last one); answered with one packet per frame. */
  | { readonly id: number; readonly kind: 'opus.encode'; readonly samples: Uint8Array };

export type OpusCall = OpusRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;

type OpusAnswer =
  | { readonly kind: 'opus.open' }
  | { readonly kind: 'opus.decode'; readonly samples: Uint8Array }
  | { readonly kind: 'opus.encode'; readonly packets: Uint8Array; readonly lengths: readonly number[] };

/** A failure carries a sentence only, never audio. */
export type OpusReply =
  | ({ readonly id: number; readonly ok: true } & OpusAnswer)
  | { readonly id: number; readonly ok: false; readonly sentence: string };
