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

import { useEffect, useSyncExternalStore } from 'react';
import { type Reference, findReferences } from './grammar.ts';
import type { ReferenceProof, ReferenceProofKind, ReferenceProofScope } from './reference-proof.ts';

/** The proofs a surface holds, by kind. A kind with no entry is not proved: its tokens stay text. */
export type ReferenceProofSet = Readonly<Partial<Record<ReferenceProofKind, ReferenceProof>>>;

/** What a surface offers a reader about the answers behind its texts. */
export interface ReferenceAnswers {
  /** Calls `listener` whenever any answer may have changed. Returns how to stop. */
  readonly subscribe: (listener: () => void) => () => void;
  /** A string that changes only when the answer to a token of `text` changes; `''` for a text with nothing proved here. */
  readonly keyFor: (text: string) => string;
  /** Starts the reads the kinds in `text` need, kept until the returned release. */
  readonly demand: (text: string) => () => void;
}

/** A token as the proofs name it: which proof, and the key as typed. `undefined` for a kind no proof hook carries. */
export const proofTokenOf = (
  reference: Reference,
): { readonly kind: ReferenceProofKind; readonly key: string } | undefined => {
  switch (reference.kind) {
    case 'task':
      return { kind: 'task', key: reference.id };
    case 'attention':
      return { kind: 'attention', key: reference.id };
    case 'skill':
      return { kind: 'skill', key: reference.name };
    case 'project':
      return { kind: 'project', key: reference.handle };
    case 'surface':
      // An attachment is proved by nobody: no listing of a session's stored files exists.
      return reference.surface === 'attachment' ? undefined : { kind: reference.surface, key: reference.key };
    default:
      return undefined;
  }
};

interface ProofToken {
  readonly kind: ReferenceProofKind;
  readonly key: string;
}

const TOKEN_CACHE_LIMIT = 1000;

/** The proof tokens of a text, remembered: `keyFor` runs once per reader per change, and a transcript is hundreds of texts. */
const tokenCache = new Map<string, readonly ProofToken[]>();

const tokensOf = (text: string): readonly ProofToken[] => {
  const known = tokenCache.get(text);
  if (known !== undefined) return known;
  const tokens = findReferences(text).flatMap(match => {
    const token = proofTokenOf(match.reference);
    return token === undefined ? [] : [token];
  });
  if (tokenCache.size >= TOKEN_CACHE_LIMIT) tokenCache.delete(tokenCache.keys().next().value as string);
  tokenCache.set(text, tokens);
  return tokens;
};

/** The answers of `proofs` for one ferret on one machine. Build once per proof set; the object is stable. */
export function createReferenceAnswers(proofs: ReferenceProofSet, ferret: string | undefined): ReferenceAnswers {
  const scope: ReferenceProofScope = { ferret };
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  const watching = new Map<ReferenceProofKind, { count: number; release: () => void }>();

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

  const keyFor = (text: string): string => {
    let key = '';
    for (const token of tokensOf(text)) {
      const proof = proofs[token.kind];
      if (proof === undefined) continue;
      const answer = proof.prove(token.key, scope);
      key += `${token.kind}:${token.key}=${answer === undefined ? '-' : `${answer.state}:${answer.key}`};`;
    }
    return key;
  };

  const demand = (text: string): (() => void) => {
    const wanted = new Map<ReferenceProofKind, Set<string>>();
    for (const token of tokensOf(text)) {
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
      else open.count += 1;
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
        if (open.count <= 0) {
          watching.delete(kind);
          open.release();
        }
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
export function useReferenceAnswers(answers: ReferenceAnswers | undefined, text: string): string {
  const key = useSyncExternalStore(
    answers?.subscribe ?? noSubscription,
    () => answers?.keyFor(text) ?? '',
    () => '',
  );
  useEffect(() => answers?.demand(text), [answers, text]);
  return key;
}
