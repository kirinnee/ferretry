import { z } from 'zod';
import type { RemoteCapability } from './wire.ts';

/**
 * THE WORKER CAPABILITY CHANNEL: what rides the link's binary frames after the welcome (docs/remotes.md). The link hands
 * these bytes over unlooked-at; this file is the one place that says how they are cut into frames and what a frame may
 * mean, so the daemon's reader and the worker's writer cannot drift. A reader FAILS CLOSED: a length that is zero or
 * over the cap, an unknown kind, a JSON body that does not parse against its table, a picture that is not a JPEG, all end
 * the channel (the caller closes the link); nothing is skipped, because a byte stream that lost its framing cannot find it
 * again honestly.
 *
 *   u32 big-endian N (1 ≤ N ≤ MAX_FRAME_BYTES), then N bytes: u8 kind, then the payload.
 *   kind 1  message  UTF-8 JSON, at most MAX_MESSAGE_BYTES, one of the two tables below.
 *   kind 2  picture  worker → daemon only: u8 idLength, the phone id (ASCII), u32 serial, u16 width, u16 height, a JPEG.
 */

export const FRAME_KIND_MESSAGE = 1;
export const FRAME_KIND_PICTURE = 2;

export const MAX_MESSAGE_BYTES = 64 * 1024;
export const MAX_PICTURE_BYTES = 1024 * 1024;
/** The picture header: id length byte, serial, width, height (the id itself is extra). */
const PICTURE_HEADER_BYTES = 1 + 4 + 2 + 2;
export const MAX_FRAME_BYTES = 1 + PICTURE_HEADER_BYTES + 64 + MAX_PICTURE_BYTES;

/** The most phones one worker may list, and the most nodes one text tree may hold: a guard against a worker that floods. */
export const MAX_PHONES_PER_WORKER = 16;
export const MAX_TREE_NODES = 500;

const NO_CONTROL = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;
const label = (max: number) => z.string().max(max).regex(NO_CONTROL);

/** What a phone is: the worker capability that offers it names the kind, and a worker cannot list a kind it did not offer. */
export const PHONE_KINDS = ['android', 'ios', 'ipados', 'watchos'] as const satisfies readonly RemoteCapability[];
export type PhoneKind = (typeof PHONE_KINDS)[number];

/** A phone id is the worker's own handle (an adb serial, a simulator UDID): printable ASCII, no spaces, bounded. */
export const PhoneIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:-]+$/);

export const PhoneSchema = z.strictObject({
  id: PhoneIdSchema,
  kind: z.enum(PHONE_KINDS),
  name: label(64).min(1),
  /** The phone's own shape, in pixels, as it is held right now (rotation changes them). */
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
});
export type Phone = z.infer<typeof PhoneSchema>;

export const PHONE_KEYS = [
  'back',
  'home',
  'recents',
  'rotate',
  'shake',
  'crown',
  'side',
  'enter',
  'backspace',
] as const;
export type PhoneKey = (typeof PHONE_KEYS)[number];

/** One row of a phone's text tree, the browser's row format: reference, role, label, bounds, actions. */
export const TreeNodeSchema = z.strictObject({
  ref: label(32).min(1),
  role: label(32),
  label: label(200),
  bounds: z.tuple([z.number().int(), z.number().int(), z.number().int().min(0), z.number().int().min(0)]),
  actions: z.array(label(16)).max(8).optional(),
});
export type TreeNode = z.infer<typeof TreeNodeSchema>;

const Req = z.number().int().min(1).max(0x7fff_ffff);

/** Daemon → worker. Every act names its phone; a worker answers `result` for the three that wait for one. */
export const DaemonMessageSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('open'), req: Req, phone: PhoneIdSchema }),
  z.strictObject({ t: z.literal('close'), req: Req, phone: PhoneIdSchema }),
  z.strictObject({ t: z.literal('tree'), req: Req, phone: PhoneIdSchema }),
  z.strictObject({
    t: z.literal('touch'),
    phone: PhoneIdSchema,
    action: z.enum(['down', 'move', 'up']),
    /** Real multi-touch: 0 to 9. */
    pointer: z.number().int().min(0).max(9),
    x: z.number().int().min(0).max(8192),
    y: z.number().int().min(0).max(8192),
  }),
  z.strictObject({ t: z.literal('key'), phone: PhoneIdSchema, key: z.enum(PHONE_KEYS) }),
  z.strictObject({ t: z.literal('text'), phone: PhoneIdSchema, text: z.string().min(1).max(256) }),
]);
export type DaemonMessage = z.infer<typeof DaemonMessageSchema>;

/** Worker → daemon. */
export const WorkerMessageSchema = z.discriminatedUnion('t', [
  /** The whole list, every time: a phone not in it is gone. */
  z.strictObject({ t: z.literal('phones'), phones: z.array(PhoneSchema).max(MAX_PHONES_PER_WORKER) }),
  z.strictObject({ t: z.literal('result'), req: Req, ok: z.boolean(), sentence: label(200).optional() }),
  z.strictObject({ t: z.literal('tree'), req: Req, nodes: z.array(TreeNodeSchema).max(MAX_TREE_NODES) }),
  /** A phone's session ended on the worker's side (the emulator stopped, the cable came out). */
  z.strictObject({ t: z.literal('ended'), phone: PhoneIdSchema }),
]);
export type WorkerMessage = z.infer<typeof WorkerMessageSchema>;

export interface Picture {
  readonly phone: string;
  readonly serial: number;
  readonly width: number;
  readonly height: number;
  readonly jpeg: Uint8Array;
}

export type ChannelFrame<M> =
  | { readonly kind: 'message'; readonly message: M }
  | { readonly kind: 'picture'; readonly picture: Picture };

const u32 = (bytes: Uint8Array, at: number): number =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, false);

/** One message as its frame. Total: a message over the cap is refused here, never sent. */
export function encodeMessage(message: DaemonMessage | WorkerMessage): Uint8Array | undefined {
  const body = new TextEncoder().encode(JSON.stringify(message));
  if (body.length > MAX_MESSAGE_BYTES) return undefined;
  const frame = new Uint8Array(4 + 1 + body.length);
  new DataView(frame.buffer).setUint32(0, 1 + body.length, false);
  frame[4] = FRAME_KIND_MESSAGE;
  frame.set(body, 5);
  return frame;
}

/** One picture as its frame (the worker's half; the daemon's tests use it too). Total, like {@link encodeMessage}. */
export function encodePicture(picture: Picture): Uint8Array | undefined {
  const id = new TextEncoder().encode(picture.phone);
  if (id.length < 1 || id.length > 64 || picture.jpeg.length < 3 || picture.jpeg.length > MAX_PICTURE_BYTES)
    return undefined;
  const length = 1 + PICTURE_HEADER_BYTES + id.length + picture.jpeg.length;
  const frame = new Uint8Array(4 + length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, length, false);
  frame[4] = FRAME_KIND_PICTURE;
  frame[5] = id.length;
  frame.set(id, 6);
  view.setUint32(6 + id.length, picture.serial, false);
  view.setUint16(10 + id.length, picture.width, false);
  view.setUint16(12 + id.length, picture.height, false);
  frame.set(picture.jpeg, 14 + id.length);
  return frame;
}

const isJpeg = (bytes: Uint8Array): boolean => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

function decodePicture(payload: Uint8Array): Picture | undefined {
  const idLength = payload[0] ?? 0;
  const jpegAt = 1 + idLength + 8;
  if (idLength < 1 || payload.length <= jpegAt) return undefined;
  const phone = new TextDecoder().decode(payload.subarray(1, 1 + idLength));
  if (!PhoneIdSchema.safeParse(phone).success) return undefined;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const width = view.getUint16(1 + idLength + 4, false);
  const height = view.getUint16(1 + idLength + 6, false);
  const jpeg = payload.subarray(jpegAt);
  if (width < 1 || height < 1 || jpeg.length > MAX_PICTURE_BYTES || !isJpeg(jpeg)) return undefined;
  return { phone, serial: view.getUint32(1 + idLength, false), width, height, jpeg: jpeg.slice() };
}

export type ChannelStep<M> =
  | { readonly ok: true; readonly frames: readonly ChannelFrame<M>[] }
  | { readonly ok: false; readonly sentence: string };

/**
 * The reader for one direction. Bounded: it holds at most one frame's worth of bytes (4 + MAX_FRAME_BYTES) and one run, then
 * either completes a frame or fails; a frame is joined once, when whole, so a megabyte picture arriving in 32 KiB runs is not
 * copied again for every run. After a failure it takes nothing more.
 */
export class ChannelReader<M> {
  #parts: Uint8Array[] = [];
  #size = 0;
  #failed: string | undefined;

  constructor(private readonly schema: z.ZodType<M>) {}

  feed(run: Uint8Array): ChannelStep<M> {
    if (this.#failed !== undefined) return { ok: false, sentence: this.#failed };
    this.#parts.push(run);
    this.#size += run.length;
    const frames: ChannelFrame<M>[] = [];
    while (this.#size >= 4) {
      const head = this.#join();
      const length = u32(head, 0);
      if (length < 1 || length > MAX_FRAME_BYTES) return this.#fail('A frame is empty or larger than a frame can be.');
      if (head.length < 4 + length) break;
      const frame = this.#decode(head.subarray(4, 4 + length));
      if (frame === undefined) return this.#fail('A frame did not read as a message or a picture of this channel.');
      frames.push(frame);
      const rest = head.subarray(4 + length);
      this.#parts = rest.length > 0 ? [rest] : [];
      this.#size = rest.length;
    }
    return { ok: true, frames };
  }

  #join(): Uint8Array {
    const only = this.#parts[0];
    if (this.#parts.length === 1 && only !== undefined) return only;
    const whole = new Uint8Array(this.#size);
    let at = 0;
    for (const part of this.#parts) {
      whole.set(part, at);
      at += part.length;
    }
    this.#parts = [whole];
    return whole;
  }

  #decode(payload: Uint8Array): ChannelFrame<M> | undefined {
    const kind = payload[0];
    const body = payload.subarray(1);
    if (kind === FRAME_KIND_PICTURE) {
      const picture = decodePicture(body);
      return picture === undefined ? undefined : { kind: 'picture', picture };
    }
    if (kind !== FRAME_KIND_MESSAGE || body.length > MAX_MESSAGE_BYTES) return undefined;
    try {
      const parsed = this.schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)));
      return parsed.success ? { kind: 'message', message: parsed.data } : undefined;
    } catch {
      return undefined;
    }
  }

  #fail(sentence: string): ChannelStep<M> {
    this.#failed = sentence;
    this.#parts = [];
    this.#size = 0;
    return { ok: false, sentence };
  }
}
