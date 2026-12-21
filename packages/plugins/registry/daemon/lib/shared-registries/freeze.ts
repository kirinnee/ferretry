/**
 * Freezing: a source read, made into one registry item version and fingerprinted. Pure over a hash.
 *
 * ## Two digests
 *
 * - `digest` is the item's digest as ONE registry's signed manifest lists it. It covers the item's identity
 *   (its registry, its id and its version number), because that is what a reader verifies.
 * - `contentDigest` is the same item with that identity normalised (`sharedCopy`), so the SAME content
 *   hashes the same whichever registry, item or version it becomes. A preview answers it, an add sends it
 *   back, "this is the same as version 2" compares it, and the one frozen copy on disk is stored by it.
 *   Because the summary is part of the item, it is part of what is bound.
 *
 * A registry's item is the shared copy with its three identity fields put back (`itemForRegistry`), and its
 * digest is checked against the one the document lists for that registry every time it is read.
 */
import {
  REGISTRY_SKILL_ENTRY_FILE,
  type RegistryDigest,
  type RegistryHarness,
  type RegistryInstallWarning,
  type RegistryMcpSetup,
  type RegistryReviewEntry,
  type RegistrySkill,
  RegistrySkillSchema,
  RegistrySummarySchema,
  LINK_ITEM_REGISTRY_ID,
  type SharedRegistryItem,
  SharedRegistryItemSchema,
  registryItemReview,
  registryItemWarnings,
  revealHidden,
  SHARED_REGISTRY_ITEM_FORMAT,
} from '../boundary.ts';
import { registryItemCanonical, type RelayCrypto } from '../relay-wire/index.ts';
import { skillFrontMatter } from '../skill-front-matter.ts';
import type { RegistryPackage } from '../../../contract/items/package.ts';
import { RegistryRefusal } from './refusal.ts';

/** An id no registry has: a version's shared copy is written under it so the registry does not matter. A link's item names it too. */
export const NORMALISED_REGISTRY_ID = LINK_ITEM_REGISTRY_ID;

/** An id no item has: a version's content is hashed under it so the identity does not matter. */
export const NORMALISED_ITEM_ID = `itm_${'A'.repeat(22)}`;

export type FrozenBody =
  | { readonly kind: 'skill'; readonly skill: RegistrySkill }
  | { readonly kind: 'mcp'; readonly mcp: RegistryMcpSetup }
  | { readonly kind: 'tool' | 'plugin'; readonly package: RegistryPackage };

export interface FreezeInput {
  readonly publisher: string;
  readonly registryId: string;
  readonly itemId: string;
  readonly itemVersion: number;
  readonly name: string;
  readonly summary: string;
  readonly harness?: RegistryHarness | undefined;
  readonly body: FrozenBody;
}

/** The item the input makes, parsed through the contract, or the contract's sentence for why it is refused. */
export function freezeItem(input: FreezeInput): SharedRegistryItem {
  const head = {
    format: SHARED_REGISTRY_ITEM_FORMAT,
    version: 1,
    publisher: input.publisher,
    registryId: input.registryId,
    itemId: input.itemId,
    itemVersion: input.itemVersion,
    name: input.name,
    summary: input.summary,
    ...(input.harness === undefined ? {} : { harness: input.harness }),
  };
  const result = SharedRegistryItemSchema.safeParse({
    ...head,
    kind: input.body.kind,
    [input.body.kind === 'tool' || input.body.kind === 'plugin' ? 'package' : input.body.kind]:
      input.body.kind === 'plugin'
        ? {
            ...input.body.package,
            source: {
              type: 'registry',
              publisher: input.publisher,
              registryId: input.registryId,
              itemId: input.itemId,
              version: input.itemVersion,
            },
          }
        : bodyOf(input.body),
  });
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? '' : ` (at ${issue.path.join('.')})`;
    throw new RegistryRefusal(
      'source_refused',
      `${input.name} cannot be shared: ${issue?.message ?? 'it is malformed'}${where}.`,
    );
  }
  return result.data;
}

const bodyOf = (body: FrozenBody): unknown =>
  body.kind === 'skill' ? body.skill : body.kind === 'mcp' ? body.mcp : body.package;

/**
 * The registry-independent copy of an item: its registry, id and version number replaced by the fixed
 * placeholders. This is what is kept on disk, once per version, and what `contentDigest` is the digest of.
 */
export const sharedCopy = (item: SharedRegistryItem): SharedRegistryItem => ({
  ...item,
  registryId: NORMALISED_REGISTRY_ID,
  itemId: NORMALISED_ITEM_ID,
  itemVersion: 1,
  ...(item.kind === 'plugin'
    ? {
        package: {
          ...item.package,
          source: {
            type: 'registry' as const,
            publisher: item.publisher,
            registryId: NORMALISED_REGISTRY_ID,
            itemId: NORMALISED_ITEM_ID,
            version: 1,
          },
        },
      }
    : {}),
});

export interface RegistryIdentity {
  readonly registryId: string;
  readonly itemId: string;
  readonly itemVersion: number;
}

/** A shared copy made into the item one registry's manifest lists: the three head fields, nothing else. */
export const itemForRegistry = (shared: SharedRegistryItem, identity: RegistryIdentity): SharedRegistryItem => ({
  ...shared,
  registryId: identity.registryId,
  itemId: identity.itemId,
  itemVersion: identity.itemVersion,
  ...(shared.kind === 'plugin'
    ? {
        package: {
          ...shared.package,
          source: {
            type: 'registry' as const,
            publisher: shared.publisher,
            registryId: identity.registryId,
            itemId: identity.itemId,
            version: identity.itemVersion,
          },
        },
      }
    : {}),
});

export interface Fingerprint {
  /** The item as given, as its registry's manifest would list it. */
  readonly digest: RegistryDigest;
  /** The shared copy: the same content whichever registry, item or version it becomes. */
  readonly contentDigest: RegistryDigest;
  /** Bytes of the item as given. */
  readonly size: number;
}

/** Both digests of an item. A document with no canonical spelling is refused rather than guessed at. */
export async function fingerprint(crypto: RelayCrypto, item: SharedRegistryItem): Promise<Fingerprint> {
  const real = await canonicalOrRefuse(crypto, item);
  const shared = await canonicalOrRefuse(crypto, sharedCopy(item));
  return { digest: real.digest, contentDigest: shared.digest, size: real.size };
}

export interface CanonicalCopy {
  readonly digest: RegistryDigest;
  readonly size: number;
  /** The canonical text: what is written to disk and what the digest covers. */
  readonly text: string;
}

/** An item's canonical text with its digest and size, or `undefined` when it has no one spelling. */
export async function canonicalCopy(crypto: RelayCrypto, item: SharedRegistryItem): Promise<CanonicalCopy | undefined> {
  return (await registryItemCanonical(crypto, item)) ?? undefined;
}

/** `canonicalCopy`, or the refusal that this item has no one canonical spelling and so cannot be shared. */
export async function canonicalOrRefuse(crypto: RelayCrypto, item: SharedRegistryItem): Promise<CanonicalCopy> {
  const copy = await canonicalCopy(crypto, item);
  if (copy === undefined)
    throw new RegistryRefusal('source_refused', `${item.name} has no one canonical spelling, so it cannot be shared.`);
  return copy;
}

/** How many files a skill holds, for "4 files": an MCP setup holds none. */
export const fileCountOf = (item: SharedRegistryItem): number | undefined =>
  item.kind === 'skill' ? item.skill.files.length : undefined;

export interface ItemReading {
  readonly review: readonly RegistryReviewEntry[];
  readonly warnings: readonly RegistryInstallWarning[];
}

/** What an installer would be shown of this item: the same functions the installer's own preview calls. */
export const readItem = (item: SharedRegistryItem): ItemReading => ({
  review: registryItemReview(item),
  warnings: registryItemWarnings(item),
});

// ── Summaries ────────────────────────────────────────────────────────────────────────────────────

const ELLIPSIS = String.fromCodePoint(0x2026);

/** A description made into the one line an item shows: whitespace folded, trimmed, cut to the bound. */
export function summaryFromDescription(description: string): string | undefined {
  const line = description.replace(/\s+/gu, ' ').trim();
  const bound = 280;
  const characters = Array.from(line);
  const cut =
    characters.length <= bound
      ? line
      : `${characters
          .slice(0, bound - 1)
          .join('')
          .trimEnd()}${ELLIPSIS}`;
  return RegistrySummarySchema.safeParse(cut).success ? cut : undefined;
}

/** What a SKILL.md says about itself in its front matter, as a summary, or why that is not usable. */
export function skillSummary(skill: RegistrySkill): { readonly summary: string } | { readonly problem: string } {
  const manifest = skill.files.find(file => file.path === REGISTRY_SKILL_ENTRY_FILE);
  const parsed = manifest === undefined ? undefined : skillFrontMatter(manifest.content);
  if (parsed === undefined)
    return {
      problem: `${REGISTRY_SKILL_ENTRY_FILE} has no description in its front matter, so there is nothing to show beside it. Give a summary of your own.`,
    };
  const summary = summaryFromDescription(parsed.description);
  if (summary === undefined)
    return {
      problem: `The description in ${REGISTRY_SKILL_ENTRY_FILE} holds characters that cannot be seen (${revealHidden(parsed.description).slice(0, 80)}). Give a summary of your own.`,
    };
  return { summary };
}

/** Whether a skill's files, as read, make a skill the contract accepts. */
export function skillOf(files: readonly { readonly path: string; readonly content: string }[]): RegistrySkill | string {
  const result = RegistrySkillSchema.safeParse({ files });
  if (result.success) return result.data;
  return result.error.issues[0]?.message ?? 'it is malformed';
}

/** A default one line for an MCP setup, when the person gave none. */
export const defaultMcpSummary = (name: string): string => `MCP server ${name}`;
