import type { HolderId, HolderWatch, ModeHolder, ModeProof, SessionMode } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { HostIdSchema } from '../../../contract/index.ts';
import type { HostRegistry } from './registry.ts';

/** What the layer hands the mode for a `link` record: the id the host key was registered under, and nothing it can widen. */
const LinkProofBody = z.object({ linkId: HostIdSchema });

/**
 * The kernel's `link` session mode (docs/relay-protocol.md §18), answered from the host registry.
 *
 * An unknown or revoked host, and a body that names no host, are ONE answer (`undefined`). `gone` then says, only when the
 * records were read, that there is none for the named host: that link alone is closed with the revoked code. `watch` is what makes revocation end a link at once: the registry holds each verified session and calls its
 * `revoked()` the moment the host is removed. The mode refuses a session whose host went away between proof and watch.
 */
export function linkMode(registry: HostRegistry): SessionMode {
  return {
    principalKind: 'link',
    holder: async (proof: ModeProof): Promise<ModeHolder | undefined> => {
      const body = LinkProofBody.safeParse(proof.body);
      return body.success ? await registry.holderFor(body.data.linkId) : undefined;
    },
    gone: async (proof: ModeProof): Promise<boolean> => {
      const body = LinkProofBody.safeParse(proof.body);
      return body.success && (await registry.isGone(body.data.linkId));
    },
    watch: (holder: HolderId, watch: HolderWatch) => registry.watch(holder, watch),
  };
}
