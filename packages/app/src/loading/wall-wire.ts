import { z } from 'zod';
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
});
export type Described = z.infer<typeof DescribedSchema>;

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
    params: z.record(z.string().max(128), z.string().max(2048)).optional(),
    conditional: z.strictObject({ ifNoneMatch: z.string().max(2048).optional() }).optional(),
    query: z.unknown().optional(),
    body: z.unknown().optional(),
    headers: z.record(z.string().max(128), z.string().max(2048)).optional(),
    quiet: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal('listen'), event: z.string().max(128) }),
  z.strictObject({ kind: z.literal('unlisten'), event: z.string().max(128) }),
  z.strictObject({ kind: z.literal('cancel'), id: z.number().int().nonnegative() }),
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
  | { readonly kind: 'event'; readonly event: string; readonly payload: unknown };
