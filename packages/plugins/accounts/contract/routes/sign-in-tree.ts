import { z } from 'zod';
import { SignInIdSchema } from './account-ids.ts';
import { AccountRefSchema, PlaceSchema } from './accounts.ts';
import { InstantSchema } from './foreign.ts';
import { IdentityKeySchema } from './identity-links.ts';
import { LoginDomainSchema } from './login-entries.ts';

/**
 * THE SIGN-IN TREE OF ONE BROWSER PROFILE (W1-6). "GitHub signs in with Google" has always been a link on the account;
 * here it is a tree per profile the owner can read: Google is the root, GitHub hangs off it, another site hangs off GitHub.
 * A node is ONE sign-in, tagged with its account and the profile; its parent is the provider sign-in it goes through.
 *
 * The tree is built from the links Accounts already holds (the sign-ins' `via` edges and the identity graph's edges). It
 * holds names, ids, places and times, never a username, a value, a cookie or a page's text.
 */

/** Most nodes one tree lists: every sign-in the index can hold. */
const MAX_SIGN_IN_TREE_NODES = 1_024;
/** The longest chain: the walk the graph already caps (`IdentityAnswer.via`) plus the site itself. */
export const MAX_SIGN_IN_CHAIN = 9;

const SignInTreeNodeSchema = z.strictObject({
  signIn: SignInIdSchema,
  /** Which account, by handle and label. */
  account: AccountRefSchema,
  place: PlaceSchema,
  /** The provider sign-in this one goes through. Absent: this node is a root. */
  parent: SignInIdSchema.optional(),
  /** Whether this sign-in is live in the profile now: seen there, and not seen signed out since. */
  signedIn: z.boolean(),
  /** When it was last seen live in this profile. */
  seenAt: InstantSchema.optional(),
  /** Other profiles that hold this sign-in, when this one does not: it is a different login there. */
  elsewhere: z.array(IdentityKeySchema).max(MAX_SIGN_IN_TREE_NODES).readonly().optional(),
});
export type SignInTreeNode = z.infer<typeof SignInTreeNodeSchema>;

/** One profile's tree, flat: nodes in sign-in id order, each naming its parent. */
export const SignInTreeSchema = z.strictObject({
  profile: IdentityKeySchema,
  nodes: z.array(SignInTreeNodeSchema).max(MAX_SIGN_IN_TREE_NODES).readonly(),
});
export type SignInTree = z.infer<typeof SignInTreeSchema>;

/** The ordered chain a login for one site runs: root first, the site last, and which of those still need a sign-in. */
export const SignInChainSchema = z.strictObject({
  profile: IdentityKeySchema,
  /** Constrained registry use only: the exact credential destination the owner must approve. */
  registry: LoginDomainSchema.optional(),
  /** The root's sign-in: the ONE key its approval is asked under. */
  root: SignInIdSchema,
  /** The site's own sign-in, the last node. */
  target: SignInIdSchema,
  nodes: z.array(SignInTreeNodeSchema).min(1).max(MAX_SIGN_IN_CHAIN).readonly(),
  /** The sign-ins that must run, root first. Empty: the site is already signed in. A signed-in node is skipped. */
  needs: z.array(SignInIdSchema).max(MAX_SIGN_IN_CHAIN).readonly(),
});
export type SignInChain = z.infer<typeof SignInChainSchema>;

/** Why no chain was drawn. Each comes with words the owner or a ferret can act on. */
const SIGN_IN_CHAIN_REFUSALS = [
  'unknown-site',
  'ambiguous-account',
  'cycle',
  'no-provider',
  'other-profile',
  'too-long',
] as const;
const SignInChainRefusalSchema = z.strictObject({
  code: z.enum(SIGN_IN_CHAIN_REFUSALS),
  message: z.string().min(1).max(500),
});
export type SignInChainRefusal = z.infer<typeof SignInChainRefusalSchema>;

/** A chain or the reason there is none. */
export type SignInChainResult =
  | { readonly ok: true; readonly chain: SignInChain }
  | { readonly ok: false; readonly refusal: SignInChainRefusal };

/**
 * `GET /v1/accounts/sign-in-trees` (W1-7): the owner's read of every profile's sign-in tree, one per browser profile that
 * holds at least one sign-in, in profile key order. The same names, ids, places and times as the tree itself.
 */
export const SignInTreesViewSchema = z.strictObject({
  v: z.literal(1),
  trees: z.array(SignInTreeSchema).max(MAX_SIGN_IN_TREE_NODES).readonly(),
});
export type SignInTreesView = z.infer<typeof SignInTreesViewSchema>;
