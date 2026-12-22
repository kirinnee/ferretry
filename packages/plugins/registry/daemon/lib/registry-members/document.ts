/**
 * What this machine keeps about the people it shares registries with: `state/registry/members.json` and
 * `state/registry/shares.json` (docs/registry.md § Members, design §3.7).
 *
 * ## The code is not here
 *
 * A share keeps the SHA-256 of its code's text (`codeSha256`) and nothing else about it. A copy of
 * these files, a backup, or a stolen disk image therefore holds fingerprints that cannot be found from
 * by trying, never a code that could be spent. The only place a code ever exists is the mint's answer.
 *
 * ## Two files, one rule
 *
 * A member's registries and a share's registries are ids into `registries.json`; deleting a registry removes
 * it from both (`RegistryMemberService.forgetRegistry`). What a read checks is each file on its own: its shape,
 * that no id or code is listed twice, and the size bounds. Whether a registry id still exists is the SERVICE's
 * check, made at each commit against the registries the directory knows, never a trust in what the file says.
 */
import {
  REGISTRY_MAX_KEYS_PER_MEMBER,
  REGISTRY_MAX_MEMBER_KEYS,
  REGISTRY_MAX_MEMBERS,
  REGISTRY_SHARE_HISTORY_MAX,
  REGISTRY_SHARE_HISTORY_STORED_MAX,
  REGISTRY_SHARE_MAX_REGISTRIES,
  REGISTRY_SHARE_USED_MAX,
  REGISTRY_SHARES_LISTED_MAX,
  RegistryMemberIdSchema,
  RegistryMemberKeyIdSchema,
  RegistryMemberLabelSchema,
  RegistryShareIdSchema,
  RegistryShareStateSchema,
  RegistryShareUsesSchema,
  InstantSchema,
  MemberClientNameSchema,
  memberNameKey,
  SharedRegistryIdSchema,
} from '../boundary.ts';
import { MemberBoxKeySchema, MemberKeySchema as WireMemberKeySchema } from '../relay-wire/index.ts';
import { z } from 'zod';

export const REGISTRY_MEMBERS_SCHEMA_VERSION = 1;
export const REGISTRY_SHARES_SCHEMA_VERSION = 1;

/** The most successful joins and redeems a share remembers: its hourly count never needs more. */
export const SHARE_SUCCESS_WINDOW_MAX = 60;

const registryIds = z
  .array(SharedRegistryIdSchema)
  .max(REGISTRY_SHARE_MAX_REGISTRIES)
  .refine(ids => new Set(ids).size === ids.length, 'each registry is named once');

/**
 * One browser of a member. `passkeyCount` is how many member passkeys it registered (phase 2b-2 files the
 * credentials themselves); zero means it can do nothing but register one, until `passkeyWindowEndsAt`.
 */
const StoredMemberKeySchema = z.strictObject({
  keyId: RegistryMemberKeyIdSchema,
  /** The browser's Ed25519 key as SPKI base64url: the only thing a member session is opened with. */
  memberKey: WireMemberKeySchema,
  /** The browser's X25519 box key; phase 6 wraps members-only content to it. */
  boxKey: MemberBoxKeySchema,
  clientName: MemberClientNameSchema,
  joinedAt: InstantSchema,
  lastSeenAt: InstantSchema.optional(),
  passkeyCount: z.number().int().min(0).max(16),
  passkeyWindowEndsAt: InstantSchema.optional(),
});
export type StoredMemberKey = z.infer<typeof StoredMemberKeySchema>;

const StoredMemberSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  label: RegistryMemberLabelSchema,
  registryIds,
  createdAt: InstantSchema,
  /** The sharing code this identity was made by (sharing mode); absent for a person the owner invited by name. */
  viaShareId: RegistryShareIdSchema.optional(),
  keys: z.array(StoredMemberKeySchema).max(REGISTRY_MAX_KEYS_PER_MEMBER),
});
export type StoredMember = z.infer<typeof StoredMemberSchema>;

const MembersShapeSchema = z.strictObject({
  schemaVersion: z.literal(REGISTRY_MEMBERS_SCHEMA_VERSION),
  members: z.array(StoredMemberSchema).max(REGISTRY_MAX_MEMBERS),
});

/** A member's name is their ID on this machine: no two are the same by {@link memberNameKey}. */
export const MembersDocumentSchema = MembersShapeSchema.check(ctx => report(ctx, membersProblem(ctx.value, true)));

function report(ctx: z.core.ParsePayload<z.infer<typeof MembersShapeSchema>>, message: string | undefined): void {
  if (message !== undefined) ctx.issues.push({ code: 'custom', message, input: ctx.value, path: ['members'] });
}

function membersProblem(document: z.infer<typeof MembersShapeSchema>, uniqueNames: boolean): string | undefined {
  const memberIds = new Set<string>();
  const keyIds = new Set<string>();
  const names = new Set<string>();
  let keys = 0;
  for (const member of document.members) {
    if (memberIds.has(member.memberId)) return `${member.memberId} is listed twice`;
    memberIds.add(member.memberId);
    if (uniqueNames) {
      const name = memberNameKey(member.label);
      if (names.has(name)) return `${member.memberId} has the same name as another member`;
      names.add(name);
    }
    for (const key of member.keys) {
      if (keyIds.has(key.keyId)) return `${key.keyId} is listed twice`;
      keyIds.add(key.keyId);
      keys += 1;
    }
  }
  if (keys > REGISTRY_MAX_MEMBER_KEYS)
    return `it holds ${String(keys)} member keys; the most is ${String(REGISTRY_MAX_MEMBER_KEYS)}`;
  return undefined;
}
export type MembersDocument = z.infer<typeof MembersDocumentSchema>;

export const EMPTY_MEMBERS_DOCUMENT: MembersDocument = { schemaVersion: REGISTRY_MEMBERS_SCHEMA_VERSION, members: [] };

const StoredShareSchema = z.strictObject({
  shareId: RegistryShareIdSchema,
  /** Lowercase hex of the SHA-256 of the code's text. The code itself is never written anywhere. */
  codeSha256: z.string().regex(/^[0-9a-f]{64}$/u, 'a SHA-256 in lowercase hex'),
  /**
   * The person this share is for. For a SHARING code (`uses.kind === 'multi'`) it is only the code's own id in the form
   * of a member id: no member ever has it, and every exchange makes a member of its own.
   */
  memberId: RegistryMemberIdSchema,
  /** The member's name at mint, for a share whose member does not exist yet or has since gone; a sharing code's own name. */
  memberLabel: RegistryMemberLabelSchema,
  /** `new`: the first join creates the member this share names. `existing`: the member was there at mint. */
  memberKind: z.enum(['new', 'existing']),
  registryIds,
  createdAt: InstantSchema,
  /** Absent for a code with no time limit; it then has a cap on exchanges (or a single use). */
  expiresAt: InstantSchema.optional(),
  uses: RegistryShareUsesSchema,
  /**
   * How many uses are spent: a single-use share has 0 or 1; a sharing code counts an exchange only when its join COMMITS.
   * It stops at the largest number the schema holds, so a busy code can never write a document the schema refuses.
   */
  used: z.number().int().min(0).max(REGISTRY_SHARE_USED_MAX),
  state: RegistryShareStateSchema,
  /** When the code stopped taking uses (spent or ended). A forgotten code is judged from this, never from an old use. */
  endedAt: InstantSchema.optional(),
  /** The owner marked this invite "They need a new passkey" (D8). Only the owner sets it; a single-use code takes it to its end. */
  newPasskey: z.boolean().optional(),
  usedBy: z
    .array(z.strictObject({ clientName: MemberClientNameSchema, keyId: RegistryMemberKeyIdSchema, at: InstantSchema }))
    // Read up to the bound the previous build wrote, then keep the latest few: what is written is always within the window.
    .max(REGISTRY_SHARE_HISTORY_STORED_MAX)
    .transform(list => list.slice(-REGISTRY_SHARE_HISTORY_MAX)),
  /** When this share's last successful joins and redeems happened, in ms, for its hourly count. */
  successes: z.array(z.number().int().min(0)).max(SHARE_SUCCESS_WINDOW_MAX),
});
export type StoredShare = z.infer<typeof StoredShareSchema>;

export const SharesDocumentSchema = z
  .strictObject({
    schemaVersion: z.literal(REGISTRY_SHARES_SCHEMA_VERSION),
    shares: z.array(StoredShareSchema).max(REGISTRY_SHARES_LISTED_MAX),
  })
  .check(ctx => {
    const issue = (message: string): void => {
      ctx.issues.push({ code: 'custom', message, input: ctx.value, path: ['shares'] });
    };
    const ids = new Set<string>();
    const hashes = new Set<string>();
    for (const share of ctx.value.shares) {
      if (ids.has(share.shareId)) return issue(`${share.shareId} is listed twice`);
      ids.add(share.shareId);
      if (hashes.has(share.codeSha256)) return issue(`${share.shareId} has the same code as another share`);
      hashes.add(share.codeSha256);
    }
  });
export type SharesDocument = z.infer<typeof SharesDocumentSchema>;

export const EMPTY_SHARES_DOCUMENT: SharesDocument = { schemaVersion: REGISTRY_SHARES_SCHEMA_VERSION, shares: [] };

/** The first problem a failed parse found, worded for a person, or `null` when it parsed. */
export function documentProblem(parsed: { readonly success: boolean; readonly error?: z.ZodError }): string | null {
  if (parsed.success) return null;
  const first = parsed.error?.issues[0];
  const where = first === undefined || first.path.length === 0 ? '' : ` (at ${first.path.join('.')})`;
  return `${first?.message ?? 'it is malformed'}${where}`;
}
