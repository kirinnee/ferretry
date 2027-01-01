/**
 * WHAT AGENDA PROVES IN AN ASK'S WORDS, beyond Board's `&F12`: `:agent` from this daemon's ferrets and `@file` through Ferrets'
 * file proof. Proof-before-link (docs/reference-standard.md): each is supplied only when its evidence is in hand, and the
 * text of an unproved reference stays text.
 *
 *   - `:agent` ..... Ferrets' addressing rule (`provedAgentReference`) over the ferret names this half already reads; an
 *     unread list proves nothing. Every answer carries THIS daemon.
 *   - `@file` ...... Ferrets' folder-listing proof (`resolveFilePaths`) through this daemon's client, so the `filesystem`
 *     grant and the agent fence decide; and only with a ferret to ask about AND Ferrets' `ferrets.file-open` as the opener.
 *
 * The files its words show (`media`: a picture, a sound, a PDF) are read the same way, for the ferret whose ask it is.
 *
 * A kind the surface the ask sits in already proves is left as it is.
 */

import {
  type FerretsFileOpen,
  heldFerretMedia,
  openReferencedFile,
  isLiveAgentCandidate,
  provedAgentReference,
  resolveFilePaths,
} from '@ferretry/core-ferrets/contract';
import type { AgendaCall } from './agenda-call.ts';
import type { FerretName } from './ferret-names.ts';
import type { DaemonId } from './machine.ts';
import type { ReferenceSurface } from '../shell.ts';

/** The ferret an ask is about, when it has one. */
export interface AgendaFerretReferences {
  readonly id: string;
  /** Brings Files on screen after the opener asked for a path. */
  readonly showFiles: () => void;
}

export interface AgendaReferenceFacts {
  readonly daemonId: DaemonId;
  /** This daemon's ferrets by id; empty until the list is read. */
  readonly names: ReadonlyMap<string, FerretName>;
  readonly client: AgendaCall;
  /** Ferrets' `ferrets.file-open` (narrowed), when exactly one provider gives it. */
  readonly fileOpen: FerretsFileOpen | undefined;
  readonly ferret?: AgendaFerretReferences;
  /** In-app navigation, which is how a proved agent opens. */
  readonly onNavigate: (to: string) => void;
}

/**
 * A key over exactly the facts the proofs read from the names: each ferret's id, callsign and LIVENESS (never its raw
 * status), and the folder of `ferretId`. Equal keys mean the names may be kept as they are.
 */
export const referenceNamesKey = (names: ReadonlyMap<string, FerretName>, ferretId: string | undefined): string =>
  JSON.stringify([
    [...names].map(([id, name]) => [id, name.handle, isLiveAgentCandidate({ id, status: name.status ?? 'idle' })]),
    (ferretId === undefined ? undefined : names.get(ferretId)?.cwd) ?? null,
  ]);

/** `outer` plus every kind the facts prove that `outer` does not already. */
export const agendaReferenceSurface = (outer: ReferenceSurface, facts: AgendaReferenceFacts): ReferenceSurface => {
  const { daemonId, names, client, fileOpen, ferret, onNavigate } = facts;
  const cwd = ferret === undefined ? undefined : names.get(ferret.id)?.cwd;
  return {
    ...outer,
    ...(outer.agentReferenceResolver !== undefined || names.size === 0
      ? {}
      : {
          agentReferenceResolver: lookup => {
            const proved = provedAgentReference(
              lookup,
              [...names].map(([id, name]) => ({ id, name: name.handle, status: name.status ?? 'idle' })),
            );
            return proved === null ? null : { daemonId, sessionId: proved.id, name: proved.name };
          },
        }),
    ...(outer.onNavigate === undefined ? { onNavigate } : {}),
    // The ask's own ferret, not the one whose chat it lies over: `bed.png` is a file of the ferret that wrote it.
    ...(ferret === undefined ? {} : { media: heldFerretMedia(client, ferret.id, cwd) }),
    ...(outer.resolveFilePaths !== undefined || ferret === undefined || fileOpen === undefined
      ? {}
      : {
          resolveFilePaths: async (candidates, signal) =>
            new Map(await resolveFilePaths(client, ferret.id, candidates, cwd, signal)),
          onCodeReferenceOpen: reference => {
            if (openReferencedFile(fileOpen, ferret.id, reference)) ferret.showFiles();
          },
        }),
  };
};
