import { z } from 'zod';
import { HookDeclsSchema } from '../hooks/decls.ts';
import type { FrameView } from '../plugin-kit/frame-view.ts';

/**
 * THE WIRE BETWEEN THE APP AND ONE WALLED FRAME (docs/security.md § Plugins from a daemon). Two directions, each a
 * strict schema, over the one `MessagePort` the app hands the frame after proving the frame by `event.source`.
 *
 * FRAME → APP is parsed and ALLOW-LISTED here: the frame runs a plugin's code, so nothing it says is believed past
 * what the schema and the wall's own checks admit. It cannot name another plugin (the wall fixes the plugin per frame),
 * another daemon (a frame has no way to name one), a device key or a session: none of them is a field.
 * APP → FRAME carries data only: the plugin's code, the theme, answers and events.
 */

const PANEL_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const SLOT_NAME = /^[a-z][a-z0-9.-]{0,63}$/u;

/** What a half's manifest says about the panels it offers: data, read by the app, never run by it. */
const DescribedSchema = z.strictObject({
  title: z.string().min(1).max(80),
  panels: z
    .array(
      z.strictObject({
        id: z.string().regex(PANEL_ID).max(40),
        slot: z.string().regex(SLOT_NAME),
        order: z.number().finite(),
      }),
    )
    .max(20),
  /** What the half offers as P3 hooks: data only, parsed here, drawn by the app. */
  hooks: HookDeclsSchema.optional(),
});
export type Described = z.infer<typeof DescribedSchema>;

/** The largest frame a plugin's socket carries either way. */
const MAX_SOCKET_FRAME = 1024 * 1024;
/** The most keys one request or socket map may carry; `wall.ts` also bounds their total bytes. */
const MAX_MAP_KEYS = 32;
const StringMap = z
  .record(z.string().max(128), z.string().max(2048))
  .refine(map => Object.keys(map).length <= MAX_MAP_KEYS, 'Too many entries.');
const SocketFrameSchema = z.union([
  z.string().max(MAX_SOCKET_FRAME),
  z.instanceof(Uint8Array).refine(bytes => bytes.byteLength <= MAX_SOCKET_FRAME),
]);

export const FromFrameSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('described'), described: DescribedSchema }),
  z.strictObject({ kind: z.literal('failed'), reason: z.string().max(300) }),
  z.strictObject({ kind: z.literal('rendered') }),
  z.strictObject({ kind: z.literal('beat') }),
  z.strictObject({ kind: z.literal('error'), message: z.string().max(300) }),
  z.strictObject({ kind: z.literal('resize'), height: z.number().finite() }),
  z.strictObject({
    kind: z.literal('request'),
    id: z.number().int().nonnegative(),
    method: z.string().min(1).max(16),
    path: z.string().max(512),
    route: z.string().max(512).optional(),
    params: StringMap.optional(),
    conditional: z.strictObject({ ifNoneMatch: z.string().max(2048).optional() }).optional(),
    query: z.unknown().optional(),
    body: z.unknown().optional(),
    headers: StringMap.optional(),
    // Accepted and ignored: a frame cannot say a read is a person's press. The signed shell decides that.
    quiet: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal('listen'), event: z.string().max(128) }),
  z.strictObject({ kind: z.literal('unlisten'), event: z.string().max(128) }),
  z.strictObject({ kind: z.literal('cancel'), id: z.number().int().nonnegative() }),
  // A socket: the frame names a compiled key and its parameters; the wall decides. There is no 'confirm' field: a frame
  // cannot claim a person pressed anything, so a refused stream is reported and never re-asked for a passkey.
  z.strictObject({
    kind: z.literal('socket-open'),
    id: z.number().int().nonnegative(),
    key: z.string().max(512),
    params: StringMap,
    query: StringMap.optional(),
  }),
  z.strictObject({ kind: z.literal('socket-send'), id: z.number().int().nonnegative(), frame: SocketFrameSchema }),
  z.strictObject({
    kind: z.literal('socket-close'),
    id: z.number().int().nonnegative(),
    code: z.number().int().min(1000).max(4999).optional(),
    reason: z.string().max(123).optional(),
  }),
  // The shared context a frame may hear: whether this daemon's event feed is live.
  // A hook host's answer to a request the app made (`ToFrame` 'hook'). Its shape is checked by the caller, per hook.
  z.strictObject({ kind: z.literal('hook-result'), id: z.number().int().nonnegative(), result: z.unknown() }),
  z.strictObject({ kind: z.literal('feed-listen') }),
  z.strictObject({ kind: z.literal('feed-unlisten') }),
]);

/** The shell's one global message, before any port exists. */
export const ShellReadySchema = z.strictObject({ kind: z.literal('shell-ready') });

export const PLUGIN_FRAME_SHELL_URL = '/plugin-frame.html';

/** The theme the frame is painted with: scheme and the design tokens' computed values (strings), nothing else. */
export interface FramePaint {
  readonly scheme: 'dark' | 'light';
  readonly tokens: Readonly<Record<string, string>>;
}

export type ToFrame =
  | {
      readonly kind: 'load';
      readonly pluginId: string;
      readonly source: string;
      readonly paint: FramePaint;
      /** `describe`: build the half, report its panels, draw nothing. `mount`: draw this panel. */
      readonly mode: 'describe' | 'mount';
      readonly view?: FrameView;
      readonly compiled: boolean;
    }
  | { readonly kind: 'paint'; readonly paint: FramePaint }
  | { readonly kind: 'view'; readonly view: FrameView }
  | {
      readonly kind: 'response';
      readonly id: number;
      readonly status: number;
      readonly body: unknown;
      readonly etag?: string;
    }
  | { readonly kind: 'event'; readonly event: string; readonly payload: unknown }
  | { readonly kind: 'socket'; readonly id: number; readonly event: 'open' }
  | { readonly kind: 'socket'; readonly id: number; readonly event: 'frame'; readonly frame: string | Uint8Array }
  | {
      readonly kind: 'socket';
      readonly id: number;
      readonly event: 'close';
      readonly reason: string;
      readonly code?: number;
      readonly refusal?: { readonly status: number; readonly body: unknown };
    }
  | { readonly kind: 'feed'; readonly live: boolean }
  | {
      readonly kind: 'hook';
      readonly id: number;
      readonly hook: 'post-process';
      readonly decl: string;
      readonly text: string;
    }
  | {
      readonly kind: 'hook';
      readonly id: number;
      readonly hook: 'menu-select';
      readonly decl: string;
      readonly subject?: string;
    };
