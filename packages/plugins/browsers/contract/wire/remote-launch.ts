import { z } from 'zod';
import {
  BROWSER_PROXY_MAX_BYPASS,
  BrowserEngineSchema,
  BrowserIdentityKeySchema,
  BrowserModeSchema,
  BrowserProxySettingSchema,
} from '../wire.ts';

/**
 * WHAT A REMOTE BROWSER IS TOLD TO START (daemon → the worker machine's browser program, the `launch` text of a `browser`
 * channel). Everything the local launcher decides before it spawns Chrome is decided HERE, on the daemon, from the same
 * config reads; the far machine only carries it out. There is no path, command or environment in it: the worker's own
 * program decides how Chrome is run, and CDP stays on loopback on that machine.
 *
 * `proxy.credentials` is the one secret on it: the proxy's sign-in, resolved for THIS launch, answered by the sign-in relay
 * that runs on the worker so Chrome never holds it. It travels only inside the end-to-end encrypted session to a worker the
 * owner registered, in this one text, and is not stored there.
 */
export const REMOTE_BROWSER_LAUNCH_VERSION = 1;

export const RemoteBrowserLaunchSchema = z.strictObject({
  v: z.literal(REMOTE_BROWSER_LAUNCH_VERSION),
  identity: BrowserIdentityKeySchema,
  viewport: z.strictObject({
    width: z.number().int().min(100).max(8_192),
    height: z.number().int().min(100).max(8_192),
  }),
  mode: BrowserModeSchema,
  engine: BrowserEngineSchema,
  /** A stealth identity: its zone and language, from where its proxy exits. Absent: not stealth. */
  stealth: z
    .strictObject({ locale: z.string().max(32).optional(), timezone: z.string().max(64).optional() })
    .optional(),
  /** Put before every page id, so two identities' pages never share an id. */
  pagePrefix: z.string().max(80).optional(),
  proxy: z
    .strictObject({
      url: BrowserProxySettingSchema.shape.url,
      bypass: z.array(z.string().max(255)).max(BROWSER_PROXY_MAX_BYPASS),
      credentials: z.strictObject({ username: z.string().max(512), password: z.string().max(512) }).optional(),
      /** The inherited switch generation; the worker ends its dependent channel when this generation retires. */
      machine: z
        .strictObject({ generation: z.number().int().nonnegative(), onDown: z.enum(['stop', 'direct']) })
        .optional(),
    })
    .optional(),
});
export type RemoteBrowserLaunch = z.infer<typeof RemoteBrowserLaunchSchema>;
