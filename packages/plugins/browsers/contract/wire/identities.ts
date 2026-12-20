import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { BrowserEngineSchema, BrowserIdentityKeySchema, BrowserMachineSchema } from '../wire.ts';

/**
 * The proxy an identity's browser goes through, by NAME only: the host and port the owner wrote. A proxy's credentials
 * are `${secret:NAME}` references the daemon never reads for Browsers, and no part of one is on this wire.
 */
export const BrowserIdentityProxySchema = z.strictObject({
  /** `host:port` of the proxy, never its sign-in. */
  name: z.string().min(1).max(300),
  /** The identity names its own proxy (`true`), or goes through the machine's (`false`). */
  own: z.boolean(),
});
export type BrowserIdentityProxy = z.infer<typeof BrowserIdentityProxySchema>;

/** One identity as the daemon knows it: the built-in `agent` and every key `browsers.yaml` names under `identities:`. */
export const BrowserIdentityRowSchema = z.strictObject({
  identity: BrowserIdentityKeySchema,
  /** The built-in identity (`agent`): it needs no entry in the file and cannot be removed. */
  builtIn: z.boolean(),
  engine: BrowserEngineSchema,
  /** The worker that holds this identity's profile; absent means this machine. */
  machine: BrowserMachineSchema.optional(),
  /** Whether this identity's Chrome runs right now: a launch still in progress is `starting`, never this. */
  running: z.boolean(),
  /** Present (`true`) only while a launch is in progress: where its traffic goes is not known yet. */
  starting: z.literal(true).optional(),
  startedAt: InstantSchema.optional(),
  /** When its profile folder last changed, `undefined` for an identity that has never opened a browser. */
  lastUsedAt: InstantSchema.optional(),
  /** The configured proxy for the NEXT launch; absent means direct. */
  proxy: BrowserIdentityProxySchema.optional(),
  /** The running Chrome's LAUNCH proxy, name only; null means direct. Absent until Chrome has launched. */
  liveProxy: z
    .strictObject({ name: z.string().min(1).max(300) })
    .nullable()
    .optional(),
});
export type BrowserIdentityRow = z.infer<typeof BrowserIdentityRowSchema>;

/** `GET /v1/browser/identities`: the real identities, running or not, in the order they are written (`agent` first). */
export const BrowserIdentitiesViewSchema = z.strictObject({
  identities: z.array(BrowserIdentityRowSchema),
  /** How many may run at once. */
  maxRunning: z.number().int().min(1),
});
export type BrowserIdentitiesView = z.infer<typeof BrowserIdentitiesViewSchema>;
