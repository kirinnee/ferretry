import { type SignInWay, SignInWaySchema } from '@ferretry/core-vault/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** At most this many sites keep a way; the one that worked longest ago goes out when another comes. */
export const MAX_SIGN_IN_WAYS = 200;

/**
 * ONE WAY AT REST: the Vault's own `SignInWaySchema` (an exact start address and its steps as addresses and kinds) plus the
 * two dates the daemon needs to keep the list short. Strict, so nothing else (a path, a username, a word of page text) can
 * ride in a file this daemon wrote.
 */
export const StoredSignInWaySchema = SignInWaySchema.extend({
  /** When the steps were first seen to work in this order. */
  learnedAt: InstantSchema,
  /** The last time a sign-in along it worked: the one with the oldest date is the first to go. */
  workedAt: InstantSchema,
});
export type StoredSignInWay = z.infer<typeof StoredSignInWaySchema>;

/** `sign-in-ways.json`: one way per start address, never more than {@link MAX_SIGN_IN_WAYS}. */
export const SignInWaysDocumentSchema = z
  .strictObject({
    ways: z.array(StoredSignInWaySchema).max(MAX_SIGN_IN_WAYS),
  })
  .refine(document => new Set(document.ways.map(way => way.start)).size === document.ways.length, {
    path: ['ways'],
    message: 'one way per start address',
  });
export type SignInWaysDocument = z.infer<typeof SignInWaysDocumentSchema>;

/** The way as the Vault reads it: no dates. */
export const bareWay = (way: StoredSignInWay): SignInWay => ({ start: way.start, steps: way.steps });
