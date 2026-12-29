/**
 * WHAT A TEXT ASKS OF THE PROOFS, AND WHAT IT HEARS BACK (docs/reference-standard.md §6). The proof hooks of
 * `reference-proof.ts` answer one kind each. This file is the layer between them and the readers, and it keeps two cost rules:
 *
 *   1. A READ STARTS ONLY FOR A TEXT THAT HOLDS ITS KIND. A reader calls {@link ReferenceAnswers.demand} with its text; the
 *      kinds found in it are watched (one `watch` per kind however many texts hold it) and given back when the last such text
 *      leaves. A chat with no `&F12` in it never starts the board read.
 *   2. A MESSAGE RE-RENDERS ONLY WHEN AN ANSWER IT USES CHANGED. {@link ReferenceAnswers.keyFor} is a string made of the answers
 *      to the tokens of ONE text, so `useSyncExternalStore` over it moves a message only when one of its own tokens' answers
 *      moved. A proof that says "something changed" wakes every reader's comparison, never every reader's render.
 *
 * The resolvers a reader proves with (`referenceProofProps`) are plain closures over the live proofs, so they keep one identity
 * for as long as the providers do: nothing is rebuilt, and nothing re-proves, unless the key says so.
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { type PullReference, type Reference, findReferences, formatReference } from './grammar.ts';
import type { ReferenceProof, ReferenceProofKind, ReferenceProofScope } from './reference-proof.ts';

/** The proofs a surface holds, by kind. A kind with no entry is not proved: its tokens stay text. */
export type ReferenceProofSet = Readonly<Partial<Record<ReferenceProofKind, ReferenceProof>>>;

/** What a surface offers a reader about the answers behind its texts. */
export interface ReferenceAnswers {
  /** Calls `listener` whenever any answer may have changed. Returns how to stop. */
  readonly subscribe: (listener: () => void) => () => void;
  /** A string that changes only when the answer to a token of `text` changes; `''` for a text with nothing proved here. */
  readonly keyFor: (text: string | readonly ProofToken[]) => string;
  /** Starts the reads the kinds in `text` need, kept until the returned release. */
  readonly demand: (text: string | readonly ProofToken[]) => () => void;
}

/** A pull request as its proof names it: the token behind `%pull:` (or `%merge:`, the same thing), so its file and lines come along. */
export const pullKeyOf = (reference: PullReference): string => {
  const token = formatReference(reference);
  return token.slice(token.indexOf(':') + 1);
};

/** A token as the proofs name it: which proof, and the key as typed. `undefined` for a kind no proof hook carries. */
export const proofTokenOf = (
  reference: Reference,
): { readonly kind: ReferenceProofKind; readonly key: string } | undefined => {
  switch (reference.kind) {
    case 'task':
      return { kind: 'task', key: reference.id };
    case 'attention':
      return { kind: 'attention', key: reference.id };
    case 'topic':
      return { kind: 'topic', key: reference.id };
    case 'loop':
      return { kind: 'loop', key: reference.id };
    case 'skill':
      return { kind: 'skill', key: reference.name };
    case 'project':
      return { kind: 'project', key: reference.handle };
    case 'surface':
      return { kind: reference.surface, key: reference.key };
    case 'pull':
      return { kind: 'pull', key: pullKeyOf(reference) };
    default:
      return undefined;
  }
};

export interface ProofToken {
  readonly kind: ReferenceProofKind;
  readonly key: string;
}

/**
 * The proof tokens of a text. A reader parses ITS text once (`useReferenceAnswers` keeps the tokens per reader with `useMemo`) and
 * hands them to `keyFor` and `demand`: no cache is shared between readers, so a chat of any size parses each of its texts once per
 * change of that text, and a store change never parses the whole transcript again.
 */
export const proofTokensOf = (text: string): readonly ProofToken[] =>
  findReferences(text).flatMap(match => {
    const token = proofTokenOf(match.reference);
    return token === undefined ? [] : [token];
  });

/** A text's tokens, or the text itself (parsed on the spot, for a caller that holds no tokens). */
const tokensOf = (source: string | readonly ProofToken[]): readonly ProofToken[] =>
  typeof source === 'string' ? proofTokensOf(source) : source;

/** How long a kind stays watched after the last text holding it left: a reply being written replaces its text at every piece. */
export const REFERENCE_LINGER_MS = 30_000;

/** The timers a linger runs on; a test hands its own so nothing waits. */
export interface ReferenceTimers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

const REAL_TIMERS: ReferenceTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as never),
};

/** The answers of `proofs` for one ferret on one machine. Build once per proof set; the object is stable. */
export function createReferenceAnswers(
  proofs: ReferenceProofSet,
  ferret: string | undefined,
  timers: ReferenceTimers = REAL_TIMERS,
): ReferenceAnswers {
  const scope: ReferenceProofScope = { ferret };
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  const watching = new Map<ReferenceProofKind, { count: number; release: () => void; timer?: unknown }>();

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    if (stop === undefined) {
      const offs = Object.values(proofs).map(proof => proof.subscribe(() => notify()));
      stop = () => {
        for (const off of offs) off();
      };
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        stop?.();
        stop = undefined;
      }
    };
  };
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const keyFor = (source: string | readonly ProofToken[]): string => {
    let key = '';
    for (const token of tokensOf(source)) {
      const proof = proofs[token.kind];
      if (proof === undefined) continue;
      const answer = proof.prove(token.key, scope);
      key += `${token.kind}:${token.key}=${answer === undefined ? '-' : `${answer.state}:${answer.key}`};`;
    }
    return key;
  };

  const demand = (source: string | readonly ProofToken[]): (() => void) => {
    const wanted = new Map<ReferenceProofKind, Set<string>>();
    for (const token of tokensOf(source)) {
      if (proofs[token.kind] === undefined) continue;
      const keys = wanted.get(token.kind) ?? new Set<string>();
      keys.add(token.key);
      wanted.set(token.kind, keys);
    }
    const held: ReferenceProofKind[] = [];
    for (const [kind, keys] of wanted) {
      const proof = proofs[kind];
      if (proof === undefined) continue;
      const open = watching.get(kind);
      if (open === undefined) watching.set(kind, { count: 1, release: proof.watch(scope) });
      else {
        if (open.timer !== undefined) timers.clear(open.timer);
        delete open.timer;
        open.count += 1;
      }
      held.push(kind);
      proof.want?.([...keys], scope);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const kind of held) {
        const open = watching.get(kind);
        if (open === undefined) continue;
        open.count -= 1;
        if (open.count > 0) continue;
        // The last text left: keep the read a while, so the next piece of a reply being written finds it still there.
        open.timer = timers.set(() => {
          if (watching.get(kind) !== open) return;
          watching.delete(kind);
          open.release();
        }, REFERENCE_LINGER_MS);
      }
    };
  };

  return { subscribe, keyFor, demand };
}

const noSubscription = (): (() => void) => () => undefined;

/**
 * The key of the answers behind `text`, and the reads it needs while mounted. A reader that draws references includes the
 * returned key in whatever it memoizes proof results with: it changes only when one of its own tokens' answers does.
 * `undefined` answers (a surface that proves nothing here) is the constant `''`.
 */
export function useReferenceAnswers(
  answers: ReferenceAnswers | undefined,
  text: string,
  parse: (text: string) => readonly ProofToken[] = proofTokensOf,
): string {
  // This reader's tokens, parsed once per text it shows: a store change re-reads the key, never re-parses the text.
  const tokens = useMemo(() => parse(text), [parse, text]);
  const key = useSyncExternalStore(
    answers?.subscribe ?? noSubscription,
    () => answers?.keyFor(tokens) ?? '',
    () => '',
  );
  useEffect(() => answers?.demand(tokens), [answers, tokens]);
  return key;
}
