import { auditKind } from '@ferretry/core-gate/contract';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { PoolEntrySchema } from './wire.ts';

/** Names and ids only (docs/audit.md): which proxy had a sign-in filed, never a value. */
export const PROXY_AUDIT = { signInFiled: auditKind('proxy.sign-in-filed') } as const;

/** `POST /v1/proxies/:name/sign-in`: the two values go in once, are filed by the daemon and never come back. */
export const ProxySignInBindingSchema = z.strictObject({
  revision: z.string().min(1).max(1024),
  entry: PoolEntrySchema,
  request: z.uuid(),
});
export type ProxySignInBinding = z.infer<typeof ProxySignInBindingSchema>;

export const ProxySignInBodySchema = ProxySignInBindingSchema.extend({
  username: z.string().min(1).max(1024),
  password: z.string().min(1).max(1024),
});

/** The secret names THIS plugin filed for a proxy's sign-in, so removing the proxy takes back exactly those. */
export const PROXIES_FILED = defineState({
  name: 'filed',
  path: 'filed.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({
    names: z.array(z.string().regex(/^PROXY_POOL_[A-Z0-9_]{1,53}$/u)).max(256),
    receipts: z
      .array(z.strictObject({ request: z.uuid(), revision: z.string().max(1024), proxy: z.string().max(32) }))
      .max(32)
      .default([]),
  }),
  maxBytes: 16_384,
  mode: 0o600,
  onDamaged: {
    narrower:
      'a sign-in filed before is no longer taken back when its proxy is removed; remove the leftover secret with `fy secret rm`',
  },
});
