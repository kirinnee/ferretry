import {
  CLASS_UNIT_SIZES,
  type LinkClass,
  type StreamSnapshot,
  UNIT_SAMPLES,
  decodeUplinkUnit,
  downlinkUnitBytesOf,
  encodeDownlinkUnit,
  framesFor,
} from '../../../contract/index.ts';
import type { MicUnit } from '../../../app/lib/stream/voice-stream.ts';

/**
 * The wire as the browser's tests see it, with the codec left out: a microphone unit's "packet" is the unit's one number written
 * as two bytes, so a test can tell which unit went where without any Opus in the way.
 */
const CLASS: LinkClass = 'clean';
export const DOWN_UNIT = downlinkUnitBytesOf(CLASS);

/** One microphone unit whose samples are all `value`, with the packet that stands for it. */
export const micUnit = (value: number): MicUnit => ({
  samples: new Int16Array(UNIT_SAMPLES).fill(value),
  packet: new Uint8Array(new Int16Array([value]).buffer),
});

/** The number a packet from {@link micUnit} stands for. */
export const unitValue = (packet: Uint8Array): number =>
  new DataView(packet.buffer, packet.byteOffset).getInt16(0, true);

/** What a sent uplink frame carried, for the class under test. */
export const sentUnit = (frame: string | Uint8Array, linkClass: LinkClass = CLASS) =>
  decodeUplinkUnit(linkClass, frame as Uint8Array);

/** A downlink unit of the class, with the packets of its audio area (the audio the snapshot names must be those packets). */
export const downUnit = (
  snapshot: Omit<StreamSnapshot, 'v' | 'state' | 'nonce' | 'turn'> &
    Partial<Pick<StreamSnapshot, 'state' | 'nonce' | 'turn'>>,
  packets: readonly Uint8Array[] = [],
  linkClass: LinkClass = CLASS,
): Uint8Array =>
  encodeDownlinkUnit(
    linkClass,
    { v: 2, state: 'listening', nonce: '0123456789abcdef', turn: 0, ...snapshot } as StreamSnapshot,
    packets,
  );

/**
 * The class Talk to test and the reply voice's sample open their stream in when the test gives the link no round trip: Connections has
 * no reading yet, and a cold link is class A (`classOfLink`), so those suites meet class A on the wire.
 */
export const COLD_LINK_CLASS: LinkClass = 'a';

/**
 * The class a voice-mode CALL opens its stream in (owner call 2026-12-20: a call opens clean and stays in one class, so the voice does
 * not change): whatever the link reads, only the person's always-on slow-link mode opens it in A. Every panel suite meets it on the wire.
 */
export const PANEL_CLASS: LinkClass = 'clean';

/**
 * A microphone unit made from raw samples, the way a panel suite feeds speech and quiet: the packet's one byte is 1 for sound and 0 for
 * the silence a mute makes, so a suite can tell on the wire what left without any codec.
 */
export const unitOf = (samples: Int16Array, silent: boolean): MicUnit => ({
  samples: silent ? new Int16Array(samples.length) : samples,
  packet: Uint8Array.of(silent ? 0 : 1),
});

/** Whether a sent packet is the silence of a mute ({@link unitOf}). */
export const isSilence = (packet: Uint8Array): boolean => packet[0] === 0;

/** A downlink unit for a reply suite: the audio its snapshot names comes with one 160-byte packet per 40 ms frame. */
export const replyUnit = (snapshot: Parameters<typeof downUnit>[0], linkClass: LinkClass = PANEL_CLASS): Uint8Array =>
  downUnit(
    snapshot,
    Array.from({ length: framesFor(snapshot.audio?.samples ?? 0) }, () =>
      new Uint8Array(CLASS_UNIT_SIZES[linkClass].upOpusBytes).fill(3),
    ),
    linkClass,
  );
