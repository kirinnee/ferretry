/**
 * Members: the people a registry is shared with (docs/registry.md § Members; design §1, §2.1–2.3, §3.1,
 * §3.2, §3.4). This file is the wire for phase 2: the share an owner mints, the member it creates, what a
 * joining browser is told, and what a member may ask for. The session records that carry a join and a
 * member's proof are `@ferretry/relay`'s `member-session.ts`; their contract is docs/relay-protocol.md §14
 * "Member sessions".
 *
 * ## A member is a person, not a device
 *
 * The owner names a member ("Alice", "Workshop Oct 31"). A member holds READ grants on chosen registries
 * and nothing else: no capability, no unlock of the machine, no step-up for anything on it, no place in
 * `state/devices.json`. One member may have many browsers; each is a member KEY the browser made and can
 * never export, plus that browser's own passkey. A browser can be a paired device of a machine AND a member
 * of it at once — two keys in two stores, neither ever standing in for the other.
 *
 * ## The code is shown once and kept as a hash
 *
 * {@link RegistryShareMintResponseSchema} is the ONLY schema here with a field for a share code, and it is
 * answered exactly once, to the owner who minted it. The publisher keeps only the code's SHA-256. No view,
 * list or audit event has a field for it (`tests/unit/registry-member.test.ts` walks every schema).
 */
import { z } from 'zod';
import { isLoopbackLinkAddress } from './foreign.ts';
import { PublishedCarriersSchema } from './foreign.ts';
import { InstantSchema } from './foreign.ts';
import { DaemonIdSchema, DaemonNameSchema, isDialableLinkAddress, readLinkFragmentFields } from './foreign.ts';
import { RegistryLabelSchema, HIDDEN_IN_LINE, SharedRegistryIdSchema } from './shared-registry.ts';
import { StepUpAssertionSchema } from './member-passkeys.ts';
import {
  REGISTRY_SHARES_LISTED_MAX,
  RegistryMemberIdSchema,
  RegistryMemberKeyIdSchema,
  RegistryShareIdSchema,
  RegistryShareCodeSchema,
  type RegistryShareCode,
} from '../wire.ts';
export {
  MEMBER_JOIN_ATTEMPTS_PER_MINUTE,
  MEMBER_JOINS_PER_HOUR,
  REGISTRY_SHARES_LISTED_MAX,
  RegistryMemberIdSchema,
  RegistryMemberKeyIdSchema,
  RegistryShareIdSchema,
  RegistryShareCodeSchema,
  type RegistryMemberId,
  type RegistryMemberKeyId,
  type RegistryShareId,
  type RegistryShareCode,
} from '../wire.ts';

export const REGISTRY_SHARES_PATH = '/v1/registry-shares' as const;
export const REGISTRY_MEMBERS_PATH = '/v1/registry-members' as const;
/** The member route table: a SEPARATE table only a member session reaches (design §3.4). */
export const SHARED_PATH = '/v1/shared' as const;
/** Where a share link opens in the app. A pairing link opens elsewhere, and neither reader accepts the other. */
export const SHARE_LINK_PATH = '/join' as const;

// ── Bounds (design §3.1, owner decisions Q3, Q4, Q13) ────────────────────────────────────────────

/**
 * The sharer picks one, or none when the code has a cap on exchanges (owner decision 2026-12-21: a sharing code may be
 * limited by how many exchange it, by time, or both). 7 and 30 days are for a workshop or a course.
 */
export const REGISTRY_SHARE_EXPIRIES = ['15m', '1h', '3h', '8h', '1d', '7d', '30d'] as const;
export const RegistryShareExpirySchema = z.enum(REGISTRY_SHARE_EXPIRIES);
export type RegistryShareExpiry = z.infer<typeof RegistryShareExpirySchema>;
export const REGISTRY_SHARE_EXPIRY_SECONDS: Readonly<Record<RegistryShareExpiry, number>> = {
  '15m': 15 * 60,
  '1h': 60 * 60,
  '3h': 3 * 60 * 60,
  '8h': 8 * 60 * 60,
  '1d': 24 * 60 * 60,
  '7d': 7 * 24 * 60 * 60,
  '30d': 30 * 24 * 60 * 60,
};

/** A sharing code's cap: how many browsers may exchange it for an identity before it ends. */
export const REGISTRY_SHARE_MULTI_CAP_DEFAULT = 50;
export const REGISTRY_SHARE_MULTI_CAP_MAX = 200;
/**
 * The largest "how many exchanged this code" a share file holds. A busy code with no cap saturates here and stays valid:
 * a counter the schema refuses would break every later write of the shares, the owner's controls included.
 */
export const REGISTRY_SHARE_USED_MAX = 1_000_000;
/** How many of a code's latest exchanges are kept and listed. The whole count is `used`; the history is a window of it. */
export const REGISTRY_SHARE_HISTORY_MAX = 50;
/**
 * The longest history a share file may HOLD when it is read: the bound a build before this one wrote. It is trimmed to
 * {@link REGISTRY_SHARE_HISTORY_MAX} as it loads and on every write, so a share this build wrote always loads and a share
 * an older build wrote never takes the owner's controls down.
 */
export const REGISTRY_SHARE_HISTORY_STORED_MAX = 1_000;
/** How many registries one share may grant. */
export const REGISTRY_SHARE_MAX_REGISTRIES = 64;
/** Live (unspent, unexpired) shares at once. */
export const REGISTRY_MAX_LIVE_SHARES = 64;

export const REGISTRY_MAX_MEMBERS = 128;
/** Browsers across every member. A full publisher refuses a join and LEAVES THE CODE LIVE, as a full pairing does. */
export const REGISTRY_MAX_MEMBER_KEYS = 512;
/**
 * Browsers one member may have. Below the publisher-wide bound, so one leaked multi-use code fills at most its
 * own member and never shuts every other invitee out. A key that never registered a passkey is removed when
 * its passkey window closes, so such a flood also drains on its own.
 */
export const REGISTRY_MAX_KEYS_PER_MEMBER = 200;

/** After a join, the new key may register its passkey for this long and do nothing else (zero-trust B2). */
export const MEMBER_PASSKEY_WINDOW_SECONDS = 600;
/** One member unlock lasts this many days (owner decision Q4): a member only reads. */
export const MEMBER_UNLOCK_DAYS_DEFAULT = 30;
export const MEMBER_UNLOCK_DAYS_MIN = 1;
export const MEMBER_UNLOCK_DAYS_MAX = 90;
/** A member key nobody used for this long is removed, like an idle device; the member stays. */
export const MEMBER_KEY_IDLE_EXPIRY_DAYS = 90;

// ── Identifiers ──────────────────────────────────────────────────────────────────────────────────

/** What a person is told when a user ID holds a character they cannot see. */
export const MEMBER_NAME_HIDDEN_MESSAGE = "A user ID can't contain hidden or invisible characters. Type it again.";

/** What a person is told when a user ID holds a character no font can be trusted to draw. */
export const MEMBER_NAME_UNDRAWABLE_MESSAGE =
  "A user ID can't contain unassigned or private-use characters. Type it again.";

/** What a person is told when a user ID mixes scripts that can pass for one another ("Аlice" with a Cyrillic А). */
export const MEMBER_NAME_MIXED_SCRIPT_MESSAGE =
  "A user ID can't mix scripts that look alike (for example Latin and Cyrillic letters). Type it again.";

const UNDRAWABLE = /[\p{Co}\p{Cn}]/u;
const NEUTRAL = /[\p{Script=Common}\p{Script=Inherited}]/u;

/** Every script Unicode 13 names. A letter of a newer script counts as one script of its own, "Unknown". */
const SCRIPT_NAMES = [
  'Adlam',
  'Ahom',
  'Anatolian_Hieroglyphs',
  'Arabic',
  'Armenian',
  'Avestan',
  'Balinese',
  'Bamum',
  'Bassa_Vah',
  'Batak',
  'Bengali',
  'Bhaiksuki',
  'Bopomofo',
  'Brahmi',
  'Braille',
  'Buginese',
  'Buhid',
  'Canadian_Aboriginal',
  'Carian',
  'Caucasian_Albanian',
  'Chakma',
  'Cham',
  'Cherokee',
  'Chorasmian',
  'Coptic',
  'Cuneiform',
  'Cypriot',
  'Cyrillic',
  'Deseret',
  'Devanagari',
  'Dives_Akuru',
  'Dogra',
  'Duployan',
  'Egyptian_Hieroglyphs',
  'Elbasan',
  'Elymaic',
  'Ethiopic',
  'Georgian',
  'Glagolitic',
  'Gothic',
  'Grantha',
  'Greek',
  'Gujarati',
  'Gunjala_Gondi',
  'Gurmukhi',
  'Han',
  'Hangul',
  'Hanifi_Rohingya',
  'Hanunoo',
  'Hatran',
  'Hebrew',
  'Hiragana',
  'Imperial_Aramaic',
  'Inscriptional_Pahlavi',
  'Inscriptional_Parthian',
  'Javanese',
  'Kaithi',
  'Kannada',
  'Katakana',
  'Kayah_Li',
  'Kharoshthi',
  'Khitan_Small_Script',
  'Khmer',
  'Khojki',
  'Khudawadi',
  'Lao',
  'Latin',
  'Lepcha',
  'Limbu',
  'Linear_A',
  'Linear_B',
  'Lisu',
  'Lycian',
  'Lydian',
  'Mahajani',
  'Makasar',
  'Malayalam',
  'Mandaic',
  'Manichaean',
  'Marchen',
  'Masaram_Gondi',
  'Medefaidrin',
  'Meetei_Mayek',
  'Mende_Kikakui',
  'Meroitic_Cursive',
  'Meroitic_Hieroglyphs',
  'Miao',
  'Modi',
  'Mongolian',
  'Mro',
  'Multani',
  'Myanmar',
  'Nabataean',
  'Nandinagari',
  'New_Tai_Lue',
  'Newa',
  'Nko',
  'Nushu',
  'Nyiakeng_Puachue_Hmong',
  'Ogham',
  'Ol_Chiki',
  'Old_Hungarian',
  'Old_Italic',
  'Old_North_Arabian',
  'Old_Permic',
  'Old_Persian',
  'Old_Sogdian',
  'Old_South_Arabian',
  'Old_Turkic',
  'Oriya',
  'Osage',
  'Osmanya',
  'Pahawh_Hmong',
  'Palmyrene',
  'Pau_Cin_Hau',
  'Phags_Pa',
  'Phoenician',
  'Psalter_Pahlavi',
  'Rejang',
  'Runic',
  'Samaritan',
  'Saurashtra',
  'Sharada',
  'Shavian',
  'Siddham',
  'SignWriting',
  'Sinhala',
  'Sogdian',
  'Sora_Sompeng',
  'Soyombo',
  'Sundanese',
  'Syloti_Nagri',
  'Syriac',
  'Tagalog',
  'Tagbanwa',
  'Tai_Le',
  'Tai_Tham',
  'Tai_Viet',
  'Takri',
  'Tamil',
  'Tangut',
  'Telugu',
  'Thaana',
  'Thai',
  'Tibetan',
  'Tifinagh',
  'Tirhuta',
  'Ugaritic',
  'Vai',
  'Wancho',
  'Warang_Citi',
  'Yi',
  'Zanabazar_Square',
] as const;
const SCRIPTS = SCRIPT_NAMES.map(name => [name, new RegExp(String.raw`\p{Script=${name}}`, 'u')] as const);

/**
 * UTS #39 "highly restrictive": one script alone, or one of the three East Asian sets, each with Latin. Common
 * and Inherited characters (digits, spaces, punctuation, combining marks) never count as a script.
 */
const ALLOWED_MIXES: readonly ReadonlySet<string>[] = [
  new Set(['Latin', 'Han', 'Hiragana', 'Katakana']),
  new Set(['Latin', 'Han', 'Bopomofo']),
  new Set(['Latin', 'Han', 'Hangul']),
];

function scriptsOf(text: string): ReadonlySet<string> {
  const found = new Set<string>();
  for (const character of text) {
    if (NEUTRAL.test(character)) continue;
    found.add(SCRIPTS.find(([, pattern]) => pattern.test(character))?.[0] ?? 'Unknown');
  }
  return found;
}

/** True when `text` (compared in NFKC, so a math or full-width look-alike counts as its plain letter) mixes scripts beyond what UTS #39 "highly restrictive" allows. */
function mixesScripts(text: string): boolean {
  const found = scriptsOf(text.normalize('NFKC'));
  return found.size > 1 && !ALLOWED_MIXES.some(allowed => [...found].every(script => allowed.has(script)));
}

/**
 * A member's name as it is STORED and SHOWN ("Alice", "Workshop Oct 31"): the registry label's rules, exactly what
 * every name was held to before the stricter rules below. Stored documents and every view read
 * with this, so a name that was valid when it was written is never made unreadable by a later rule.
 */
export const RegistryMemberLabelSchema = RegistryLabelSchema;

/**
 * A name the owner is CHOOSING now (a new person, a rename, a lookup): their user ID on this machine. The registry
 * label's rules, which refuse every hidden, format and control character, because an invisible character would
 * make two look-alike IDs; no private-use or unassigned code point, which a font may draw as nothing; and no
 * name that mixes look-alike scripts. What stays possible is a name wholly in one script that looks like another
 * (an all-Cyrillic "аlісе" beside a Latin "alice"); no rule over letters alone can see that. Only input is held
 * to this: an older name that breaks it stays readable and the owner can rename it.
 */
export const RegistryMemberNameSchema = z
  .string()
  .min(1)
  .max(80)
  .refine(text => text.trim() === text, 'no spaces at the start or the end')
  .refine(text => !HIDDEN_IN_LINE.test(text), MEMBER_NAME_HIDDEN_MESSAGE)
  .refine(text => !UNDRAWABLE.test(text), MEMBER_NAME_UNDRAWABLE_MESSAGE)
  .refine(text => !mixesScripts(text), MEMBER_NAME_MIXED_SCRIPT_MESSAGE);

/**
 * What makes two names the SAME person: NFKC (so a full-width or ligature look-alike is the same name), trimmed,
 * every run of whitespace collapsed to one space, and case-folded. A name is a member's ID on this machine, so
 * "Alice", "alice", "ＡＬＩＣＥ" and "Alice  " are one person. Pure and total; the stored name keeps the owner's own
 * spelling, only comparison uses this.
 */
export function memberNameKey(name: string): string {
  const folded = name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toUpperCase().toLowerCase();
  return folded.normalize('NFKC');
}

/** What the joining browser calls itself ("Firefox on a Mac"). Shown to the owner; never trusted. */
export const MemberClientNameSchema = RegistryLabelSchema;

// ── The owner's side (routes on A, `sharing.use`) ────────────────────────────────────────────────

/**
 * Who a share is for. `{ name }` is the person's ID on this machine and the daemon resolves it: a name that
 * is already somebody's (compared by {@link memberNameKey}) reaches that same person, an unknown name makes
 * (and reserves) a new one. The two `kind` arms are what `fy registry share` sends: `new` is refused with
 * `member_exists` when the name is taken, so it can never make a second person of the same name.
 */
export const RegistryShareMemberSchema = z.union([
  z.strictObject({ name: RegistryMemberNameSchema }),
  z.strictObject({ kind: z.literal('new'), label: RegistryMemberNameSchema }),
  z.strictObject({ kind: z.literal('existing'), memberId: RegistryMemberIdSchema }),
]);
export type RegistryShareMember = z.infer<typeof RegistryShareMemberSchema>;

/**
 * Single use: the code burns on its first redemption and is for the one person it names. Multi use is SHARING MODE
 * (owner decision 2026-12-21): any browser may exchange the code for its OWN permanent identity, a member of its own
 * that the owner can remove alone, named after the code ("Workshop 1", "Workshop 2"). The code ends at its cap (how
 * many exchange it), at its expiry, or when the owner ends it; a `cap` is optional when there is an expiry, and an
 * identity that already holds what the code gives re-enters without using the cap. The `member` of such a request
 * names the CODE, not a person, so it can never be an existing member.
 */
export const RegistryShareUsesSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('single') }),
  z.strictObject({
    kind: z.literal('multi'),
    cap: z.number().int().min(2).max(REGISTRY_SHARE_MULTI_CAP_MAX).optional(),
  }),
]);
export type RegistryShareUses = z.infer<typeof RegistryShareUsesSchema>;

const distinctRegistry = z
  .array(SharedRegistryIdSchema)
  .min(1)
  .max(REGISTRY_SHARE_MAX_REGISTRIES)
  .refine(ids => new Set(ids).size === ids.length, 'each registry is named once');

/**
 * `POST /v1/registry-shares`: mint one share. A governed caller confirms with a passkey proved for this
 * act alone (`share-registry`), as minting a pairing code does: it adds access.
 */
export const RegistryShareMintRequestSchema = z
  .strictObject({
    registryIds: distinctRegistry,
    member: RegistryShareMemberSchema,
    /** Absent only when something else bounds the code: a single use, or a cap on exchanges. */
    expiresIn: RegistryShareExpirySchema.optional(),
    uses: RegistryShareUsesSchema,
    /**
     * D8: the owner's own mark that this one invite is for a person who needs a NEW passkey (a lost device). Never set by
     * the machine; refused on a multi-use code. Absent is "no": a person who already has a passkey proves it to join.
     */
    newPasskey: z.boolean().optional(),
  })
  .refine(
    request => request.expiresIn !== undefined || (request.uses.kind === 'multi' && request.uses.cap !== undefined),
    'Give the code a time limit. Only a sharing code may go without one, and then it needs a number of exchanges.',
  )
  .refine(
    request => request.uses.kind === 'single' || !('kind' in request.member && request.member.kind === 'existing'),
    'A sharing code makes a new identity for each person, so it cannot name a member who is already here.',
  );
export type RegistryShareMintRequest = z.infer<typeof RegistryShareMintRequestSchema>;

export const RegistryShareStateSchema = z.enum(['live', 'spent', 'expired', 'ended']);
export type RegistryShareState = z.infer<typeof RegistryShareStateSchema>;

/** One share, as the owner's lists show it. It never carries the code. */
export const RegistryShareViewSchema = z.strictObject({
  shareId: RegistryShareIdSchema,
  memberId: RegistryMemberIdSchema,
  memberLabel: RegistryMemberLabelSchema,
  registryIds: z.array(SharedRegistryIdSchema).max(REGISTRY_SHARE_MAX_REGISTRIES),
  createdAt: InstantSchema,
  /** Absent for a code with no time limit (it has a cap on exchanges instead). */
  expiresAt: InstantSchema.optional(),
  uses: RegistryShareUsesSchema,
  state: RegistryShareStateSchema,
  /** The owner marked this invite "They need a new passkey" (D8). Absent when they did not. */
  newPasskey: z.boolean().optional(),
  /** How many exchanges the code has made so far (a refused join never counts). It stops at {@link REGISTRY_SHARE_USED_MAX}. */
  used: z.number().int().min(0).max(REGISTRY_SHARE_USED_MAX),
  /** Who used it, newest last: the browser's own name and when. Only the latest {@link REGISTRY_SHARE_HISTORY_MAX} are listed; `used` is the whole count. */
  usedBy: z
    .array(z.strictObject({ clientName: MemberClientNameSchema, keyId: RegistryMemberKeyIdSchema, at: InstantSchema }))
    .max(REGISTRY_SHARE_HISTORY_MAX),
});
export type RegistryShareView = z.infer<typeof RegistryShareViewSchema>;

/**
 * The answer to a mint, given ONCE: the code, and the link that carries it in its fragment. The publisher
 * keeps only the code's SHA-256, so there is nothing to show again — a lost code is ended and minted anew.
 */
export const RegistryShareMintResponseSchema = z.strictObject({
  share: RegistryShareViewSchema,
  code: RegistryShareCodeSchema,
  /** `https://<app>/join#v1;url=…;fp=…;share=…` — {@link formatShareFragment}. */
  link: z
    .string()
    .max(2_048)
    .regex(/^https?:\/\/[^\s#]+#v1;/u, 'a share link'),
  /**
   * The person this invite names is here and has NO passkey left on any browser, so nobody can prove one for them. The
   * app pre-ticks "They need a new passkey" from this; the owner still marks it, and the machine never does.
   */
  noPasskeyLeft: z.boolean().optional(),
});
export type RegistryShareMintResponse = z.infer<typeof RegistryShareMintResponseSchema>;

export const RegistryShareListSchema = z.strictObject({
  shares: z.array(RegistryShareViewSchema).max(REGISTRY_SHARES_LISTED_MAX),
});
export type RegistryShareList = z.infer<typeof RegistryShareListSchema>;

/** One browser of a member, as the owner sees it. */
export const RegistryMemberKeyViewSchema = z.strictObject({
  keyId: RegistryMemberKeyIdSchema,
  clientName: MemberClientNameSchema,
  joinedAt: InstantSchema,
  lastSeenAt: InstantSchema.optional(),
  /** How many passkeys this browser registered. Zero means it can do nothing but register one. */
  passkeys: z.number().int().min(0).max(16),
  /** Open while the new key may still register its passkey; absent once it closed. */
  passkeyWindowEndsAt: InstantSchema.optional(),
});
export type RegistryMemberKeyView = z.infer<typeof RegistryMemberKeyViewSchema>;

/** `GET /v1/registry-members`: a person, the registries they may read, and each of their browsers. */
export const RegistryMemberViewSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  label: RegistryMemberLabelSchema,
  registryIds: z.array(SharedRegistryIdSchema).max(REGISTRY_SHARE_MAX_REGISTRIES),
  createdAt: InstantSchema,
  /** The sharing code this identity was made by; absent for a person the owner invited by name. */
  viaShareId: RegistryShareIdSchema.optional(),
  keys: z.array(RegistryMemberKeyViewSchema).max(REGISTRY_MAX_MEMBER_KEYS),
});
export type RegistryMemberView = z.infer<typeof RegistryMemberViewSchema>;

export const RegistryMemberListSchema = z.strictObject({
  members: z.array(RegistryMemberViewSchema).max(REGISTRY_MAX_MEMBERS),
  /** Only for `GET /v1/registry-members?name=…`: the id of the person that name already is, so a share sheet can say so. */
  match: RegistryMemberIdSchema.optional(),
});
export type RegistryMemberList = z.infer<typeof RegistryMemberListSchema>;

/** `PATCH /v1/registry-members/:memberId`: the owner's name for a person. */
export const RegistryMemberRenameRequestSchema = z.strictObject({ label: RegistryMemberNameSchema });
export type RegistryMemberRenameRequest = z.infer<typeof RegistryMemberRenameRequestSchema>;

/** `DELETE /v1/registry-members/:memberId`: a person removed, with their browsers, and the shares that named them ended. */
export const RegistryMemberRevokedSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  keysRemoved: z.number().int().min(0).max(REGISTRY_MAX_KEYS_PER_MEMBER),
  sharesEnded: z.number().int().min(0).max(REGISTRY_SHARES_LISTED_MAX),
});
export type RegistryMemberRevoked = z.infer<typeof RegistryMemberRevokedSchema>;

/**
 * `DELETE /v1/registry-shares/:shareId/members`: every identity a sharing code made, removed by the daemon (not one call per
 * row the app happened to load), so an identity made a moment ago goes too. A failure is named and the rest still go; asking
 * again finishes what failed.
 */
export const RegistryShareIdentitiesRemovedSchema = z.strictObject({
  shareId: RegistryShareIdSchema,
  removed: z.number().int().min(0).max(REGISTRY_MAX_MEMBERS),
  failed: z
    .array(z.strictObject({ memberId: RegistryMemberIdSchema, message: z.string().min(1).max(200) }))
    .max(REGISTRY_MAX_MEMBERS),
});
export type RegistryShareIdentitiesRemoved = z.infer<typeof RegistryShareIdentitiesRemovedSchema>;

/** `DELETE /v1/registry-members/:memberId/keys/:keyId`: one browser of a person removed. */
export const RegistryMemberKeyRemovedSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  keyId: RegistryMemberKeyIdSchema,
});
export type RegistryMemberKeyRemoved = z.infer<typeof RegistryMemberKeyRemovedSchema>;

/** `DELETE /v1/registry-members/:memberId/registries/:registryId`: one registry taken away from a person. */
export const RegistryMemberRegistryRemovedSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  registryId: SharedRegistryIdSchema,
});
export type RegistryMemberRegistryRemoved = z.infer<typeof RegistryMemberRegistryRemovedSchema>;

// ── The joining browser ──────────────────────────────────────────────────────────────────────────

/**
 * A passkey assertion that proves a person at a later join: what `navigator.credentials.get` produced, over the
 * challenge the daemon sent in the `join-challenge` answer. The same bytes a step-up assertion has, minus the
 * rotation a join has no use for.
 */
export const MemberJoinProofSchema = StepUpAssertionSchema.omit({ rotation: true });
export type MemberJoinProof = z.infer<typeof MemberJoinProofSchema>;

/**
 * What a browser is told the one moment its join succeeded, inside the sealed `joined` record. Like the
 * pairing response it has no field for a key, a proof or a fingerprint, and it is embedded WHOLE so the
 * next field added here crosses a relay the day it ships.
 *
 * IT NAMES NO REGISTRY, only how many. Both join outcomes are padded to one size (`@ferretry/relay`'s
 * `MEMBER_JOIN_OUTCOME_BYTES`) so a relay operator cannot read the outcome from the record's length, and a
 * list of names is what would make a `joined` too large to pad cheaply. The browser reads the names from
 * `GET /v1/shared/me` once it has a passkey, and the publisher names the passkey itself.
 */
export const MemberJoinedResponseSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  keyId: RegistryMemberKeyIdSchema,
  label: RegistryMemberLabelSchema,
  daemonId: DaemonIdSchema,
  daemonName: DaemonNameSchema,
  /** How many registries this member may read now. Their names come from `GET /v1/shared/me`. */
  registryCount: z.number().int().min(0).max(REGISTRY_SHARE_MAX_REGISTRIES),
  carriers: PublishedCarriersSchema.default([]),
  /** The new key must register its passkey before this; after it, the key is useless until the owner re-opens it. */
  passkeyWindowEndsAt: InstantSchema,
  memberUnlockDays: z.number().int().min(MEMBER_UNLOCK_DAYS_MIN).max(MEMBER_UNLOCK_DAYS_MAX),
});
export type MemberJoinedResponse = z.infer<typeof MemberJoinedResponseSchema>;

// ── The member route table (`/v1/shared/*`, a member session only) ──────────────────────────────

/** `GET /v1/shared/me`: who this browser is here, what it may read now, and whether it is unlocked. */
export const SharedMeSchema = z.strictObject({
  memberId: RegistryMemberIdSchema,
  keyId: RegistryMemberKeyIdSchema,
  label: RegistryMemberLabelSchema,
  daemonId: DaemonIdSchema,
  daemonName: DaemonNameSchema,
  registries: z
    .array(
      z.strictObject({
        registryId: SharedRegistryIdSchema,
        name: RegistryLabelSchema,
        revision: z.number().int().min(1),
      }),
    )
    .max(REGISTRY_SHARE_MAX_REGISTRIES),
  carriers: PublishedCarriersSchema.default([]),
  /**
   * When this browser's member unlock ends. There is no "unlocked" flag: this route is reachable ONLY from an
   * unlocked session, and a key-only holder must never read the label or the registries.
   */
  unlockExpiresAt: InstantSchema,
  passkeys: z.number().int().min(0).max(16),
});
export type SharedMe = z.infer<typeof SharedMeSchema>;

/**
 * `GET /v1/shared/contract`: the effective contract hash of Registries' member routes, so a member's app can guard its
 * `/v1/shared/*` calls against the surface it was built for. It names this one hash and nothing else: no inventory, no
 * other plugin (redesign §9.6).
 */
export const SharedContractSchema = z.strictObject({ contract: z.string().min(1) });
export type SharedContract = z.infer<typeof SharedContractSchema>;

/**
 * `POST /v1/shared/redeem`: a browser that already belongs to a member spends a code (design §2.3). The
 * publisher BURNS the code first, whatever happens next, so no answer can leave it alive for somebody else.
 */
export const SharedRedeemRequestSchema = z.strictObject({ code: RegistryShareCodeSchema });
export type SharedRedeemRequest = z.infer<typeof SharedRedeemRequestSchema>;

export const SharedRedeemResponseSchema = z.strictObject({
  /** Registries this member gained by the code; empty when it already held them all. */
  added: z
    .array(z.strictObject({ registryId: SharedRegistryIdSchema, name: RegistryLabelSchema }))
    .max(REGISTRY_SHARE_MAX_REGISTRIES),
});
export type SharedRedeemResponse = z.infer<typeof SharedRedeemResponseSchema>;

/**
 * Why a share step was refused. A JOIN is never told any of these: every join failure is one generic
 * `join-refused` record (docs/relay-protocol.md §14). These answer an authenticated member or the owner.
 *
 * - `share_refused`: the code is unknown, spent, expired or ended — one answer for all four.
 * - `share_other_member`: the code was minted for a different member; it is burned and the owner is told
 *   (owner decision Q5). A browser is one member per publisher.
 * - `share_new_member`: the code makes a new member, and this browser already is one here.
 * - `members_full`: the publisher holds its most members or keys; the code is left live.
 * - `member_unknown`, `member_key_unknown`, `registry_unknown`, `share_unknown`: the owner named an id this
 *   publisher does not have.
 * - `member_exists`: a name is somebody's already (a person is their name on this machine). The refusal carries
 *   that person's `memberId`; a mint by `{ name }` never raises it, it reaches that person instead.
 */
export const REGISTRY_SHARE_REFUSALS = [
  'share_refused',
  'share_other_member',
  'share_new_member',
  'members_full',
  'member_unknown',
  'member_key_unknown',
  'registry_unknown',
  'share_unknown',
  'member_exists',
] as const;
export const RegistryShareRefusalSchema = z.enum(REGISTRY_SHARE_REFUSALS);
export type RegistryShareRefusal = z.infer<typeof RegistryShareRefusalSchema>;

// ── The share link ───────────────────────────────────────────────────────────────────────────────

/** What a share link carries: the publisher's address, its fingerprint, and the code — in the fragment only. */
export interface ShareLinkSeed {
  readonly daemonUrl: string;
  readonly daemonId: z.infer<typeof DaemonIdSchema>;
  readonly code: RegistryShareCode;
}

/**
 * A share fragment, for surfaces that gate before parsing: `v1` with a `share=` field. A pairing fragment
 * (`PAIRING_FRAGMENT_PATTERN`, any `v1`) also admits a share fragment, so a surface ROUTES BY PATH — `/join`
 * is a share, the pairing page a pairing — and only then gates and parses.
 */
export const SHARE_FRAGMENT_PATTERN = /^#?v1;(?:[^;]*;)*share=/u;

/**
 * Writes the one fragment form for one share: `v1;url=…;fp=…;share=…`. The pairing fragment's grammar
 * (`docs/pairing.md`), with the code under its OWN field name, `share`, so a pairing reader handed a
 * share link refuses it for lacking `code`, and this reader refuses a pairing link for lacking `share`.
 * The code never enters a path or a query: a link preview fetcher never sees a fragment.
 */
export function formatShareFragment(seed: ShareLinkSeed): string {
  const code = RegistryShareCodeSchema.parse(seed.code);
  const daemonId = DaemonIdSchema.parse(seed.daemonId);
  return `v1;url=${encodeURIComponent(seed.daemonUrl)};fp=${encodeURIComponent(daemonId)};share=${code}`;
}

/** The full share link: the app's `/join` page with the fragment. */
export function shareLinkUrl(appOrigin: string, seed: ShareLinkSeed): string {
  const url = new URL(SHARE_LINK_PATH, appOrigin);
  url.hash = formatShareFragment(seed);
  return url.toString();
}

/**
 * Reads a share fragment back, or throws the reason it cannot. The SAME field reader as a pairing link
 * (`readLinkFragmentFields`): an unrecognised field is ignored, a repeated one refused. One name is refused
 * rather than ignored — `code`, which only a pairing link carries — so a link holding both a pairing code
 * and a share code is read by neither. The publisher's address must be http(s). No field names a
 * rendezvous: the app finds one itself.
 */
export function parseShareFragment(fragment: string): ShareLinkSeed {
  const fields = readLinkFragmentFields(fragment, 'share link');
  if (fields.has('code')) throw new Error('this is a pairing link, not a share link');
  if (fields.has('k')) throw new Error('this is a download link, not a share link');
  const daemonUrl = fields.get('url');
  const fingerprint = fields.get('fp');
  const code = fields.get('share');
  if (daemonUrl === undefined || fingerprint === undefined || code === undefined)
    throw new Error('share link must include url, fp and share');
  if (!isDialableLinkAddress(daemonUrl)) throw new Error('share link publisher address is not an http or https URL');
  const daemonId = DaemonIdSchema.safeParse(fingerprint);
  if (!daemonId.success) throw new Error('share link carries an invalid fingerprint');
  const parsedCode = RegistryShareCodeSchema.safeParse(code);
  if (!parsedCode.success) throw new Error('share link carries an invalid code');
  return { daemonUrl, daemonId: daemonId.data, code: parsedCode.data };
}

/** Said beside a share link that only a rendezvous carries: who is on the path, and what they can and cannot see. */
export const SHARE_LINK_RELAYED_NOTICE =
  'A person opening this link reaches this machine through the relay it is connected to. The relay sees this machine’s fingerprint, the person’s IP address, when they connect and how much is sent, and can tell whether they joined; never the code, their keys, their name or the registries.';

/**
 * WHAT THE OWNER IS TOLD BESIDE A SHARE LINK, composed once for the share sheet and `fy registry share`, as
 * `localOnlyNotice` is for a pairing link. A daemon mints a loopback-address share link only when it dials a
 * rendezvous another browser can discover (docs/registry.md), so a loopback link IS a relayed link and the
 * disclosure belongs beside it. A direct link, or one that does not read, gets nothing.
 */
export function shareLinkNotice(link: string): string | undefined {
  try {
    return isLoopbackLinkAddress(parseShareFragment(new URL(link).hash).daemonUrl)
      ? SHARE_LINK_RELAYED_NOTICE
      : undefined;
  } catch {
    return undefined;
  }
}

// ── The member passkey's name ────────────────────────────────────────────────────────────────────

/**
 * WebAuthn lets an authenticator cut `user.name` at 64 BYTES, anywhere, so the name is built to fit 64 bytes
 * of UTF-8 itself and is never cut by somebody else.
 */
export const MEMBER_PASSKEY_NAME_MAX_BYTES = 64;

const SEPARATOR = ' · ';
const ELLIPSIS = '…';
const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** `text` cut to at most `max` UTF-8 bytes, at a character boundary, with an ellipsis when it was cut. */
const shortenToBytes = (text: string, max: number): string => {
  if (bytesOf(text) <= max) return text;
  let kept = '';
  for (const character of text) {
    if (bytesOf(kept + character) + bytesOf(ELLIPSIS) > max) break;
    kept += character;
  }
  return kept + ELLIPSIS;
};

/**
 * The name a member passkey is registered under (design §3.2): "‹member› · ‹registry or 'N registries'› ·
 * ‹publisher›", e.g. "Alice · Sam's skills · studio-box", so a person with five shares can tell their
 * passkeys apart and knows which one to delete when access ends. It fits {@link MEMBER_PASSKEY_NAME_MAX_BYTES}:
 * when it would not, each part is shortened to its own byte budget, the publisher's name kept longest
 * because it is what tells two publishers' passkeys apart.
 *
 * It is the publisher's own text and proves nothing: a hostile publisher may call itself "studio-box" too.
 * The passkey's `user.id` is the member KEY id, not the member id, so a synced passkey manager — which
 * replaces a passkey with the same RP and `user.id` — never lets a member's second browser overwrite the
 * first browser's passkey.
 */
export function memberPasskeyName(memberLabel: string, registryNames: readonly string[], daemonName: string): string {
  const what = registryNames.length === 1 ? (registryNames[0] ?? '') : `${registryNames.length} registries`;
  const name = [memberLabel, what, daemonName].join(SEPARATOR);
  if (bytesOf(name) <= MEMBER_PASSKEY_NAME_MAX_BYTES) return name;
  // The member gets at most 14 bytes and the registry 18; the publisher gets everything left (at least 24).
  const label = shortenToBytes(memberLabel, 14);
  const registry = shortenToBytes(what, 18);
  const left = MEMBER_PASSKEY_NAME_MAX_BYTES - bytesOf(label) - bytesOf(registry) - 2 * bytesOf(SEPARATOR);
  return [label, registry, shortenToBytes(daemonName, left)].join(SEPARATOR);
}
