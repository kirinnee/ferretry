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

/** Bounded value-free receipts for completed filings; credentials are removed only by the owner. */
export const PROXY_FILINGS = defineState({
  name: 'filings',
  path: 'filings.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({
    receipts: z
      .array(z.strictObject({ request: z.uuid(), revision: z.string().max(1024), proxy: z.string().max(32) }))
      .max(32),
  }),
  maxBytes: 16_384,
  mode: 0o600,
  onDamaged: { narrower: 'proxy sign-in filing is refused until its request receipt file is repaired' },
});
