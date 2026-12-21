/** Verified foreign copies waiting for a target. Memory only, bounded like ordinary previews, caller-bound. */
import {
  REGISTRY_INSTALL_PREVIEW_TTL_SECONDS,
  LINK_REVIEW_ENDED_SENTENCE,
  RegistryLinkOpenedSchema,
  type RegistryLinkOpened,
  type RegistryLinkOpenRequest,
  type RegistryLinkProvenance,
  type SharedRegistryLinkBundle,
} from '../boundary.ts';
import { verifyLinkBundle, type RelayCrypto } from '../relay-wire/index.ts';
import { REGISTRY_PREVIEW_MAX_KEPT } from './previews.ts';
import { RegistryInstallRefusalError } from './ports.ts';

interface HeldLink {
  readonly view: RegistryLinkOpened;
  readonly caller: string;
  readonly bundle: SharedRegistryLinkBundle;
  readonly provenance: RegistryLinkProvenance;
  readonly expiresAt: number;
}
const ended = (): never => {
  throw new RegistryInstallRefusalError('registry_preview_expired', LINK_REVIEW_ENDED_SENTENCE);
};

export class RegistryOpenedLinks {
  readonly #held = new Map<string, HeldLink>();
  constructor(private readonly deps: { readonly crypto: RelayCrypto; now(): number; mint(prefix: 'cip'): string }) {}

  async open(request: RegistryLinkOpenRequest, caller: string): Promise<RegistryLinkOpened> {
    const { bundle } = request;
    const document = bundle.signedLink.link;
    const checked = await verifyLinkBundle(this.deps.crypto, bundle, {
      publisher: request.publisher,
      bundleId: document.bundleId,
      sequence: document.sequence,
      now: new Date(this.deps.now()),
    });
    if (!checked.ok)
      throw new RegistryInstallRefusalError(
        checked.refusal === 'link_stale' ? 'registry_preview_expired' : 'registry_signature_invalid',
        checked.refusal === 'link_stale'
          ? LINK_REVIEW_ENDED_SENTENCE
          : 'This copy could not be verified against the link’s fingerprint. Nothing was installed.',
      );
    const { link, item } = checked.value;
    if (item.kind !== 'skill' && item.kind !== 'mcp')
      throw new RegistryInstallRefusalError(
        'registry_not_installable',
        'A download link carries one skill or MCP setup.',
      );
    const now = this.deps.now();
    const expiresAt = Math.min(now + REGISTRY_INSTALL_PREVIEW_TTL_SECONDS * 1000, Date.parse(link.notAfter));
    if (expiresAt <= now) return ended();
    for (const [id, held] of this.#held) if (held.expiresAt <= now) this.#held.delete(id);
    const sameLink = [...this.#held.values()].filter(
      held =>
        held.caller === caller &&
        held.provenance.publisher === link.publisher &&
        held.provenance.linkId === link.linkId,
    );
    if (sameLink.some(held => held.bundle.signedLink.link.sequence > link.sequence))
      throw new RegistryInstallRefusalError(
        'registry_revision_older',
        'This machine has already seen a newer copy of this link.',
      );
    // An ambiguous hand-off response can be retried without granting another lifetime or evicting another review.
    const existing = sameLink.find(held => held.bundle.signedLink.link.sequence === link.sequence);
    if (existing !== undefined) return existing.view;
    const provenance: RegistryLinkProvenance = {
      source: 'link',
      publisher: link.publisher,
      publisherName: link.publisherName,
      linkId: link.linkId,
      itemId: item.itemId,
      kind: item.kind,
      name: item.name,
      version: item.itemVersion,
      digest: link.item.digest,
    };
    const view = RegistryLinkOpenedSchema.parse({
      openedId: this.deps.mint('cip'),
      expiresAt: new Date(expiresAt).toISOString(),
      provenance,
      summary: item.summary,
      kind: link.kind,
    });
    this.#held.set(view.openedId, { view, caller, bundle: structuredClone(bundle), provenance, expiresAt });
    const mine = [...this.#held.entries()].filter(([, held]) => held.caller === caller);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - REGISTRY_PREVIEW_MAX_KEPT))) this.#held.delete(id);
    return view;
  }

  get(openedId: string, caller: string): HeldLink {
    const held = this.#held.get(openedId);
    if (held === undefined || held.caller !== caller) return ended();
    if (held.expiresAt <= this.deps.now()) {
      this.#held.delete(openedId);
      return ended();
    }
    return held;
  }
}
