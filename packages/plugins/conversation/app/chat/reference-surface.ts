/**
 * THE CHAT'S ONE REFERENCE SURFACE (today's `sessionReferenceSurface`): what every Markdown reader inside one ferret's
 * conversation proves and opens a reference with. The provider is the shell's (`@ferretry/app`); the builder is the
 * chat screen's, because only the chat knows the daemon, the ferret and what Conversation may read.
 *
 * PROOF IS PER-KIND, AND ABSENCE IS HONEST (docs/reference-standard.md). A resolver is supplied only for a kind
 * this daemon can prove; every other kind stays prose rather than a link that goes nowhere. Conversation itself reads Ferrets
 * and Asks only; the kinds other plugins own are proved by those plugins (below):
 *
 *   - `:agent` ......... proved from this daemon's fleet through Ferrets' addressing rule (`provedAgentReference`, the
 *     rule the daemon applies to `fy send <name>`); an unread fleet, an unknown name and a name two ferrets hold prove
 *     nothing. Every answer carries THIS daemon, so a reference cannot open another daemon's ferret.
 *   - `@file` .......... proved by Ferrets' file proof (`resolveFilePaths`: a folder listing through the daemon's file
 *     route, which the `filesystem` grant and the agent fence decide) AND only where Ferrets' `ferrets.file-open` hook
 *     gives an opener. A refused listing, a denied, ignored or escaping entry, or no hook leaves the path as prose.
 *   - `+project` ...... proved by Projects through the `conversation.reference-proof.project` hook, through the same shared layer as the
 *     five kinds below (`useReferenceProofs`): a read starts only while a text holding `+x` is on screen.
 *   - `&task`, `^ask`, `/skill` and `$skill`, `%terminal:` and `%browser:` ... proved by THEIR OWNERS through the
 *     `conversation.reference-proof.<kind>` hooks on this daemon (`useReferenceProofs`, `proofs` below): Board, Agenda, Skills, Terminals
 *     and Browsers. A kind nobody provides stays prose, a read starts only while a text holding its kind is on screen, and a message
 *     draws again only when an answer it uses changed (docs/reference-standard.md §6). A shell or page the owner proves gone is a
 *     tombstone; with no listing the surface resolver answers nothing either way — the one honest state with no evidence.
 *
 * fy-render blocks draw through Conversation's own fences — only where `HypermediaProse`
 * reads this surface's `fences`; Markdown never draws one, though this surface is spread into every Markdown in the chat — and a `card` block asks this
 * daemon's board; a media block's `src: @path` is read through the same client and the same grants an `@file` is proved
 * with, and so is a picture, a sound, a film or a PDF a text shows (`media`, Ferrets’ one reader; `mediaOf` for the words of another ferret). Every destination is in this daemon, so a reference cannot open another daemon's anything.
 */

import { createSurfaceReferenceResolver, type ReferenceProofs, type ReferenceSurface } from '@ferretry/app';
import {
  heldFerretMedia,
  type FerretsFileOpen,
  openReferencedFile,
  provedAgentReference,
  readFerretFile,
  resolveFilePaths,
} from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { fyRenderFences } from '../render/fences.tsx';
import type { FyRenderWorkspaceReader } from '../render/fy-render.ts';
import type { ChatFleet } from './chat-fleet.ts';

export interface ChatReferenceSurfaceOptions {
  readonly daemonId: string;
  readonly ferretId: string;
  /** In-app navigation, for the one reference kind that IS a route. */
  readonly onNavigate?: (to: string) => void;
  /** This daemon's fleet; `undefined` is not read yet, and nothing is proved from it. */
  readonly fleet?: ChatFleet | undefined;
  /**
   * `&task`, `^ask`, `/skill`, `%terminal:` and `%browser:`, proved by their owners through the `conversation.reference-proof.<kind>`
   * hooks on THIS daemon (`useReferenceProofs`). A kind nobody provides adds nothing and stays text; a chat holding none of a
   * kind starts no read for it.
   */
  readonly proofs?: ReferenceProofs | undefined;
  /** This daemon's client: the `@file` proof and a media block's file read go through it, and nothing else does. */
  readonly client?: Pick<PluginClient, 'call'> | undefined;
  /** Ferrets' `ferrets.file-open` (narrowed); without it an `@file` has no opener and stays prose. */
  readonly fileOpen?: FerretsFileOpen | undefined;
  /** Brings the Files panel on screen after an opener asked for a path. */
  readonly showFiles?: (() => void) | undefined;
  /**
   * A file proof built once by the caller ({@link chatFileProof}); it wins over `client`/`fileOpen`/`showFiles`. A
   * caller that rebuilds this surface when the fleet changes keeps THIS value, so the Markdown readers do not
   * re-run their folder listings for a fleet change that left this ferret's folder alone.
   */
  readonly files?: ChatFileProof | undefined;
}

/** The two props that prove and open an `@file`; a reader re-lists a folder whenever their identity changes. */
export interface ChatFileProof {
  readonly resolveFilePaths: NonNullable<ReferenceSurface['resolveFilePaths']>;
  readonly onCodeReferenceOpen: NonNullable<ReferenceSurface['onCodeReferenceOpen']>;
}

/** The `@file` proof of one ferret in `cwd`, or `undefined` without a client or an opener (the path stays prose). */
export function chatFileProof(
  options: Pick<ChatReferenceSurfaceOptions, 'ferretId' | 'client' | 'fileOpen' | 'showFiles'> & {
    readonly cwd: string | undefined;
  },
): ChatFileProof | undefined {
  const { ferretId, client, fileOpen, showFiles, cwd } = options;
  if (client === undefined || fileOpen === undefined) return undefined;
  return {
    resolveFilePaths: async (candidates, signal) =>
      new Map(await resolveFilePaths(client, ferretId, candidates, cwd, signal)),
    onCodeReferenceOpen: reference => {
      if (openReferencedFile(fileOpen, ferretId, reference)) showFiles?.();
    },
  };
}

/** Assemble the surface one ferret's chat can honestly offer. Build once per daemon and ferret; keep it stable. */
export function chatReferenceSurface(options: ChatReferenceSurfaceOptions): ReferenceSurface {
  const { daemonId, ferretId, onNavigate, fleet, client } = options;
  const cwd = fleet?.folders.get(ferretId);
  const files = options.files ?? chatFileProof({ ...options, cwd });
  const readMedia: FyRenderWorkspaceReader | undefined =
    client === undefined
      ? undefined
      : async (path, signal, folder) => await readFerretFile(client, ferretId, path, cwd, signal, folder);
  return {
    fences: fyRenderFences({ cardEmbed: { daemon: daemonId }, readWorkspaceMedia: readMedia }),
    ...(client === undefined
      ? {}
      : {
          media: heldFerretMedia(client, ferretId, cwd),
          mediaOf: ferret => heldFerretMedia(client, ferret, fleet?.folders.get(ferret)),
        }),
    surfaceReferenceResolver: createSurfaceReferenceResolver({ daemonId, sessionId: ferretId }, undefined, undefined),
    ...(fleet === undefined
      ? {}
      : {
          agentReferenceResolver: lookup => {
            const proved = provedAgentReference(lookup, fleet.candidates);
            return proved === null ? null : { daemonId, sessionId: proved.id, name: proved.name };
          },
        }),
    ...files,
    ...(options.proofs === undefined ? {} : { ...options.proofs.props, referenceAnswers: options.proofs.answers }),
    ...(onNavigate === undefined ? {} : { onNavigate }),
  };
}
