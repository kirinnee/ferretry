import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** The user name the forwarder's own sign-in carries; the password is the machine's forwarder token. */
export const FORWARDER_USER = 'fy';
/** What the forwarder leaves out of the route: the machine itself. The forwarder is on loopback, so a loopback call must not loop. */
export const FORWARDER_NO_PROXY = '127.0.0.1,localhost';
/** The variables a ferret's tools read to find a proxy, both spellings. */
export const FORWARDER_PROXY_ENV = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
] as const;

/**
 * Where the forwarder listens and what a caller must present. Both outlive a daemon restart so a ferret that kept its
 * environment keeps working: a new port or token would strand every running pane behind a refused sign-in.
 * It is a sign-in to a loopback listener of this daemon only; the proxies' own credentials are never in it.
 */
export const ForwarderFileSchema = z.strictObject({
  port: z.number().int().min(1).max(65_535),
  token: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type ForwarderFile = z.infer<typeof ForwarderFileSchema>;

/** `state/proxies/forwarder.json`, `0600`. A damaged file is replaced by a fresh port and token at the next start. */
export const PROXIES_FORWARDER = defineState({
  name: 'forwarder',
  path: 'forwarder.json',
  store: 'json',
  format: 1,
  schema: ForwarderFileSchema,
  maxBytes: 1024,
  mode: 0o600,
  onDamaged: {
    narrower: 'the forwarder starts on a fresh port and token; panes started before then must be restarted',
  },
});
