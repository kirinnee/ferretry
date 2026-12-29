/**
 * THE REFERENCE PROOF: how a reader learns that a token such as `+ferretry` names something real, from the plugin that owns
 * the thing. docs/reference-standard.md §6 is the contract; this file is the one shape every reader reaches (the chat, the
 * agenda, the board) without depending on one another or on the plugin that proves.
 *
 * The OFFERER is Conversation: it declares `conversation.reference-proof.<kind>` in its contract, one name per kind because
 * a hook name has exactly one provider (`surfaces/app-hooks.ts`). The OWNER of the facts provides it (Projects, for
 * `project`). A reader here takes the hook by name and proves through it. A parity test in Conversation pins that its
 * declaration and this shape agree.
 *
 * ONE MACHINE PER PROOF. The shell builds a provider's hook per daemon, over that daemon's client, so a proof answers for the
 * machine it was read from and never another: `useAppHook(daemon, name)` is the whole scoping, and `prove`, `href` and
 * `open` take no machine because they cannot reach one. A reader drawing two machines reads two proofs.
 *
 * WHAT A KIND NEEDS (the paper check for the kinds not built yet):
 *   - `project` .... machine-wide: one read of the project list. href = the project's page.
 *   - `task` ....... machine-wide: `GET /v1/board/ids`, kept live by `board.changed`. href = the task's board page.
 *   - `attention` .. machine-wide (an ask's id is unique on its machine): one read of the ask by id, only for ids a text holds (`want`).
 *     href = the item's own page.
 *   - `topic` ...... machine-wide: one read of the topic by id, only for ids a text holds. Topics' own, so it stands without the Agenda.
 *     href = its ferret's chat with that topic open beside it.
 *   - `loop` ....... machine-wide: one read of the loop by id, only for ids a text holds (Loops). `here` opens its tab beside the chat, href = its page.
 *   - `skill` ...... per ferret: the ferret's skills catalog. No route: `open` shows the Skills tab. Never `closed`.
 *   - `terminal` ... per ferret: the live terminals (Terminals); `closed` is the tombstone, only from a read that started after the
 *     key was named (`listed-proof.ts`). `open` opens the tab.
 *   - `browser` .... per ferret: the live pages (Browsers); the same shape. A kind has ONE owner: `%terminal:` and `%browser:`
 *     are two kinds because Terminals and Browsers are two plugins, and a name with two providers is nobody.
 *   - `pull` ....... per ferret: the repositories of the project the text stands in, one read however many are named (Pulls). The key is the
 *     whole token behind `%pull:`, so its file and lines come along. `here` opens its tab beside the chat, href = its page.
 *
 * FAIL CLOSED. No provider (not installed, paused on that machine, two plugins giving the name, nothing read yet) leaves the
 * kind without a resolver and the token plain text. `prove` answering `undefined` is "cannot say", never "no".
 */

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useAppHook } from '../shell/app-hooks.ts';
import type { ReferenceSurface } from './reference-surface.tsx';

/** The kinds a proof may be offered for. The reference grammar owns what each token looks like. */
export const REFERENCE_PROOF_KINDS = [
  'project',
  'task',
  'attention',
  'topic',
  'loop',
  'skill',
  'terminal',
  'browser',
  'phone',
  'attachment',
  'pull',
] as const;
export type ReferenceProofKind = (typeof REFERENCE_PROOF_KINDS)[number];

/** The app-hook name of a kind's proof (Conversation offers it; the owner of the kind provides it). */
export const referenceProofHookName = (kind: ReferenceProofKind): string => `conversation.reference-proof.${kind}`;

/** Where a proof is asked. `ferret` is the ferret the text belongs to; a machine-wide proof ignores it, and a text with none has none. */
export interface ReferenceProofScope {
  readonly ferret?: string | undefined;
}

/**
 * What a provider knows about one reference: `open` it is there, `archived` it is there and says so (still a link),
 * `closed` it was there and is gone (a terminal or page only: a struck-through tombstone, never a link).
 */
export interface ReferenceProofAnswer {
  /** The CANONICAL key (a project's current handle, a task's id): the key as typed may be an old alias or another case. */
  readonly key: string;
  /** The thing's own name, plain text; never put in an address. A reader may use it for a label; none shows it on hover yet. */
  readonly title?: string;
  readonly state: 'open' | 'archived' | 'closed';
}

export interface ReferenceProof {
  readonly scope: 'machine' | 'ferret';
  /** Calls `listener` whenever an answer may have changed. Returns how to stop. */
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Starts the provider's read for this scope and keeps it live until released. A reader that CAN show the kind starts it while it is
   * mounted (the chat does, for every open chat, whether or not a text holds the token): the provider makes it ONE shared read per
   * machine however many readers watch, so a machine nobody has open is never asked.
   */
  readonly watch: (scope: ReferenceProofScope) => () => void;
  /**
   * Names the keys the texts on screen hold, for a proof that reads ONE thing per key (an ask by id) rather than a whole list. Called
   * with keys as typed, any number of times; a provider reads each once while it is watched. Absent: `watch` reads all there is.
   */
  readonly want?: (keys: readonly string[], scope: ReferenceProofScope) => void;
  /** What is known NOW, from what `watch` read, for the key AS TYPED. `undefined` is "cannot prove". */
  readonly prove: (key: string, scope: ReferenceProofScope) => ReferenceProofAnswer | undefined;
  /** The thing's own address (a route path inside this machine), built from the canonical key only. */
  readonly href?: (key: string, scope: ReferenceProofScope) => string | undefined;
  /** Shows the thing beside the very text that names it, the page staying where it is; `false` (or absent): it is opened by its address. */
  readonly here?: (key: string, scope: ReferenceProofScope, opener?: HTMLElement | null) => boolean;
  /** Opens a kind with no route. */
  readonly open?: (key: string, scope: ReferenceProofScope, opener?: HTMLElement | null) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Whether a provided value has the shape of a {@link ReferenceProof}. */
export const isReferenceProof = (value: unknown): value is ReferenceProof =>
  isRecord(value) &&
  (value.scope === 'machine' || value.scope === 'ferret') &&
  typeof value.subscribe === 'function' &&
  typeof value.watch === 'function' &&
  typeof value.prove === 'function' &&
  (value.href === undefined || typeof value.href === 'function') &&
  (value.open === undefined || typeof value.open === 'function') &&
  (value.want === undefined || typeof value.want === 'function') &&
  (value.here === undefined || typeof value.here === 'function') &&
  (typeof value.href === 'function' || typeof value.open === 'function');

/** One proof as a reader uses it: what it knows now, for this ferret. Replaced (a new object) whenever an answer may have changed. */
export interface ReferenceProofView {
  readonly prove: (key: string) => ReferenceProofAnswer | undefined;
  readonly href: (key: string) => string | undefined;
  readonly open: (key: string, opener?: HTMLElement | null) => void;
}

/**
 * A counter that moves whenever the proof says an answer may have changed: what `useSyncExternalStore` compares. It moves once
 * on subscribing too: a change between the first render and the moment React subscribes would otherwise be missed until the next one.
 */
const versionOf = (
  proof: ReferenceProof | undefined,
): { subscribe: (cb: () => void) => () => void; read: () => number } => {
  let version = 0;
  return {
    subscribe: listener => {
      if (proof === undefined) return () => undefined;
      const stop = proof.subscribe(() => {
        version += 1;
        listener();
      });
      version += 1;
      listener();
      return stop;
    },
    read: () => version,
  };
};

/**
 * The proof of `kind` on `daemon`, for `ferret`: `undefined` while nobody provides it there. Starts the provider's read
 * while a reader is mounted and gives it back on unmount. The view is a new object whenever an answer may have changed, so a
 * resolver built from it re-proves every token it paints.
 */
export function useReferenceProof(
  daemon: string | undefined,
  kind: ReferenceProofKind,
  ferret?: string,
): ReferenceProofView | undefined {
  const provided = useAppHook(daemon, referenceProofHookName(kind));
  const proof = isReferenceProof(provided) ? provided : undefined;
  const store = useMemo(() => versionOf(proof), [proof]);
  const version = useSyncExternalStore(store.subscribe, store.read, store.read);
  useEffect(() => (proof === undefined ? undefined : proof.watch({ ferret })), [proof, ferret]);
  // `version` is a dependency on purpose: it is what makes the view new.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the version is the point
  return useMemo(
    () =>
      proof === undefined
        ? undefined
        : {
            prove: key => proof.prove(key, { ferret }),
            href: key => proof.href?.(key, { ferret }),
            open: (key, opener) => proof.open?.(key, { ferret }, opener),
          },
    [proof, ferret, version],
  );
}

/** The three props that prove, address and open a `+project`; a reader spreads them into its `ReferenceSurface`. */
export type ProjectReferenceProps = Pick<
  ReferenceSurface,
  'projectReferenceResolver' | 'projectHref' | 'onProjectOpen'
>;

const NO_PROJECT_PROPS: ProjectReferenceProps = {};

/**
 * A project proof as the Markdown and hypermedia readers' props. The resolver answers the project's CURRENT handle (an old
 * alias as typed still links) and whether it is archived; a closed or unknown answer is no link. Nothing provided: no props, so
 * the token stays prose. A click opens the project's address through `onNavigate`, else the provider's own `open`.
 */
export function projectReferenceProps(
  view: ReferenceProofView | undefined,
  onNavigate: ((to: string) => void) | undefined,
): ProjectReferenceProps {
  if (view === undefined) return NO_PROJECT_PROPS;
  return {
    projectReferenceResolver: handle => {
      const answer = view.prove(handle);
      return answer === undefined || answer.state === 'closed'
        ? null
        : { handle: answer.key, archived: answer.state === 'archived' };
    },
    projectHref: handle => view.href(handle),
    onProjectOpen: (handle, opener) => {
      const to = view.href(handle);
      if (to !== undefined && onNavigate !== undefined) onNavigate(to);
      else view.open(handle, opener);
    },
  };
}

/** `+project` props for one machine and ferret: the hook, its read kept while mounted, and the props from it. */
export function useProjectReferences(
  daemon: string | undefined,
  ferret: string | undefined,
  onNavigate: ((to: string) => void) | undefined,
): ProjectReferenceProps {
  const view = useReferenceProof(daemon, 'project', ferret);
  return useMemo(() => projectReferenceProps(view, onNavigate), [view, onNavigate]);
}

/** The two props that prove and open a `%attachment:` token; a reader spreads them into its `ReferenceSurface`. */
export type AttachmentReferenceProps = Pick<ReferenceSurface, 'surfaceReferenceResolver' | 'onSurfaceOpen'>;

const NO_ATTACHMENT_PROPS: AttachmentReferenceProps = {};

/**
 * `%attachment:` props for one machine and ferret, for a page (the Agenda's own) that is not the chat: a file the ferret holds
 * links by its own name and opens beside the page; one it does not hold is struck through; nothing provided, or no ferret, the
 * token stays prose.
 */
export function useAttachmentReferences(
  daemon: string | undefined,
  ferret: string | undefined,
): AttachmentReferenceProps {
  const view = useReferenceProof(daemon, 'attachment', ferret);
  return useMemo(() => {
    if (view === undefined || ferret === undefined) return NO_ATTACHMENT_PROPS;
    return {
      surfaceReferenceResolver: lookup => {
        if (lookup.surface !== 'attachment') return undefined;
        const answer = view.prove(lookup.key);
        if (answer === undefined) return undefined;
        if (answer.state === 'closed') return { state: 'closed' };
        return {
          state: 'open',
          daemonId: daemon ?? '',
          sessionId: ferret,
          surface: 'attachment',
          key: answer.key,
          ...(answer.title === undefined ? {} : { label: answer.title }),
        };
      },
      onSurfaceOpen: (target, opener) => {
        if (target.surface === 'attachment') view.open(target.key, opener);
      },
    };
  }, [view, daemon, ferret]);
}

/**
 * A page that sits over ANOTHER ferret's chat (an Agenda item from ferret X over the chat of ferret Y) already has a surface
 * resolver, and that one proves against Y: a file of X would be struck through, which is untrue. So for `%attachment:` the item's
 * OWN ferret decides (`own`); every other surface kind, and the opening of every other kind, goes to `outer` as before.
 */
export function composeAttachmentReferences(
  own: AttachmentReferenceProps,
  outer: AttachmentReferenceProps,
): AttachmentReferenceProps {
  const { surfaceReferenceResolver: mine, onSurfaceOpen: opens } = own;
  // No ferret of its own: nothing to add, the surface it sits in stays exactly as it is.
  if (mine === undefined) return NO_ATTACHMENT_PROPS;
  return {
    surfaceReferenceResolver: lookup =>
      lookup.surface === 'attachment' ? mine(lookup) : outer.surfaceReferenceResolver?.(lookup),
    onSurfaceOpen: (target, opener) => {
      if (target.surface === 'attachment') opens?.(target, opener);
      else outer.onSurfaceOpen?.(target, opener);
    },
  };
}
