/**
 * THE PROPS A READER PROVES AND OPENS WITH, FROM THE PROOFS A SURFACE HOLDS (docs/reference-standard.md §4 and §6): one
 * mapping per kind, spread once into the surface by the screen that owns the ferret (the chat's is
 * `conversation/app/chat/reference-surface.ts`).
 *
 * Every function here is a closure over the LIVE proofs, never over an answer: the surface keeps one identity while the
 * providers do, and a message learns that an answer moved from `useReferenceAnswers` (`reference-demand.ts`), not from a new
 * resolver. Each one is asked again at paint and again at the click, so a thing that went away since paint opens nothing:
 * an open that finds no answer returns without navigating.
 *
 *   - `task` ....... machine-wide; opens the task's board page (an address, so a middle click works too).
 *   - `attention` .. machine-wide (an ask's id is unique on its machine); opens the item's own page, under this ferret's chat.
 *   - `topic` ...... machine-wide; shown in the Topics tab beside the chat, else its own ferret's chat with that tab open.
 *   - `loop` ....... machine-wide; shown as a tab beside the chat on screen, else on the loop's own page.
 *   - `skill` ...... per ferret; no address, the provider opens the Skills tab.
 *   - `project` ... machine-wide; opens the project's page; an old alias as typed answers the CURRENT handle, and an archived one still links.

 *   - `terminal` and `browser` .. per ferret, two proofs combined into the one surface answer: open, proved closed (a
 *     tombstone), or no evidence (plain text). The provider opens that tab.
 *   - `pull` ....... per ferret; opens the pull request's tab beside the chat, at its file and lines, else its own page.
 */

import { useMemo } from 'react';
import { useAppHook } from '../shell/app-hooks.ts';
import { useOpenBeside } from './open-beside.ts';
import {
  createReferenceAnswers,
  pullKeyOf,
  type ReferenceAnswers,
  type ReferenceProofSet,
} from './reference-demand.ts';
import {
  isReferenceProof,
  type ReferenceProof,
  type ReferenceProofKind,
  referenceProofHookName,
} from './reference-proof.ts';
import type { ReferenceSurface } from './reference-surface.tsx';

/** The reference-surface fields a proof set can fill. */
export type ReferenceProofProps = Pick<
  ReferenceSurface,
  | 'taskReferenceResolver'
  | 'taskHref'
  | 'onTaskOpen'
  | 'agendaReferenceResolver'
  | 'agendaHref'
  | 'onAgendaOpen'
  | 'topicReferenceResolver'
  | 'topicHref'
  | 'onTopicOpen'
  | 'loopReferenceResolver'
  | 'loopHref'
  | 'onLoopOpen'
  | 'projectReferenceResolver'
  | 'projectHref'
  | 'onProjectOpen'
  | 'skillReferenceResolver'
  | 'onSkillOpen'
  | 'surfaceReferenceResolver'
  | 'onSurfaceOpen'
  | 'pullReferenceResolver'
  | 'pullHref'
  | 'onPullOpen'
>;

export interface ReferenceProofPropsInput {
  readonly daemonId: string;
  /** The ferret the texts belong to: the scope of a per-ferret proof, and the session a proved surface carries. */
  readonly ferret: string | undefined;
  readonly proofs: ReferenceProofSet;
  /** In-app navigation (no reload: a running call goes on). Without it a kind with an address falls back to the provider's `open`. */
  readonly onNavigate: ((to: string) => void) | undefined;
  /** Runs what shows a tab in the way that gets it SEEN (`open-beside.ts`); absent: runs it as it is. */
  readonly beside?: ((ask: () => void) => void) | undefined;
}

/** The kinds that are proved for one ferret and open beside its chat. */
const SURFACE_PROOFS = ['terminal', 'browser', 'phone', 'attachment'] as const satisfies readonly ReferenceProofKind[];

/** Whether an answer is a thing a reader may link: there, or there and archived. A closed one is never a link. */
const linkable = (state: 'open' | 'archived' | 'closed' | undefined): boolean =>
  state === 'open' || state === 'archived';

/** The props the proofs in `input` make possible. A kind with no proof adds nothing, so its tokens stay text. */
export function referenceProofProps(input: ReferenceProofPropsInput): ReferenceProofProps {
  const { daemonId, ferret, proofs, onNavigate, beside = ask => ask() } = input;
  const scope = { ferret };
  const provedBy = (kind: ReferenceProofKind, key: string) => {
    const proof: ReferenceProof | undefined = proofs[kind];
    const answer = proof?.prove(key, scope);
    return proof === undefined || answer === undefined || !linkable(answer.state)
      ? undefined
      : { proof, key: answer.key };
  };
  /** Shows it beside the text when the provider can; else opens by address when it has one and the reader can navigate, else by its own `open`. */
  const open = (kind: ReferenceProofKind, key: string, opener: HTMLElement | null | undefined): void => {
    const proved = provedBy(kind, key);
    if (proved === undefined || proved.proof.here?.(proved.key, scope, opener) === true) return;
    const to = proved.proof.href?.(proved.key, scope);
    if (to !== undefined && onNavigate !== undefined) onNavigate(to);
    else beside(() => proved.proof.open?.(proved.key, scope, opener));
  };
  const props: { -readonly [Key in keyof ReferenceProofProps]: ReferenceProofProps[Key] } = {};

  if (proofs.task !== undefined) {
    props.taskReferenceResolver = id => provedBy('task', id) !== undefined;
    props.taskHref = id => {
      const proved = provedBy('task', id);
      return proved?.proof.href?.(proved.key, scope);
    };
    props.onTaskOpen = (id, opener) => open('task', id, opener);
  }
  if (proofs.attention !== undefined) {
    props.agendaReferenceResolver = id => provedBy('attention', id) !== undefined;
    props.agendaHref = id => {
      const proved = provedBy('attention', id);
      return proved?.proof.href?.(proved.key, scope);
    };
    props.onAgendaOpen = (id, opener) => open('attention', id, opener);
  }
  if (proofs.topic !== undefined) {
    props.topicReferenceResolver = id => provedBy('topic', id) !== undefined;
    props.topicHref = id => {
      const proved = provedBy('topic', id);
      return proved?.proof.href?.(proved.key, scope);
    };
    props.onTopicOpen = (id, opener) => open('topic', id, opener);
  }
  if (proofs.loop !== undefined) {
    props.loopReferenceResolver = id => provedBy('loop', id) !== undefined;
    props.loopHref = id => {
      const proved = provedBy('loop', id);
      return proved?.proof.href?.(proved.key, scope);
    };
    props.onLoopOpen = (id, opener) => open('loop', id, opener);
  }
  if (proofs.project !== undefined) {
    // The project's CURRENT handle answers an old alias as typed, and an archived project is still a link (it says so).
    props.projectReferenceResolver = handle => {
      const proved = provedBy('project', handle);
      const answer = proofs.project?.prove(handle, scope);
      return proved === undefined || answer === undefined
        ? null
        : { handle: proved.key, archived: answer.state === 'archived' };
    };
    props.projectHref = handle => {
      const proved = provedBy('project', handle);
      return proved?.proof.href?.(proved.key, scope);
    };
    props.onProjectOpen = (handle, opener) => open('project', handle, opener);
  }
  if (proofs.skill !== undefined) {
    props.skillReferenceResolver = name => provedBy('skill', name) !== undefined;
    props.onSkillOpen = (name, opener) => open('skill', name, opener);
  }
  if (SURFACE_PROOFS.some(kind => proofs[kind] !== undefined)) {
    props.surfaceReferenceResolver = lookup => {
      const proof = proofs[lookup.surface];
      const answer = proof?.prove(lookup.key, scope);
      if (answer === undefined || ferret === undefined) return undefined;
      return answer.state === 'closed'
        ? { state: 'closed' }
        : {
            state: 'open',
            daemonId,
            sessionId: ferret,
            surface: lookup.surface,
            key: answer.key,
            // A stored file is shown by its own name; a terminal or page keeps the token it was written with.
            ...(lookup.surface === 'attachment' && answer.title !== undefined ? { label: answer.title } : {}),
          };
    };
    props.onSurfaceOpen = (target, opener) => open(target.surface, target.key, opener);
  }
  if (proofs.pull !== undefined) {
    props.pullReferenceResolver = reference => provedBy('pull', pullKeyOf(reference)) !== undefined;
    props.pullHref = reference => {
      const proved = provedBy('pull', pullKeyOf(reference));
      return proved?.proof.href?.(proved.key, scope);
    };
    props.onPullOpen = (reference, opener) => open('pull', pullKeyOf(reference), opener);
  }
  return props;
}

/** What a screen that owns a ferret gets for its readers: the props to spread into the surface, and the answers behind them. */
export interface ReferenceProofs {
  readonly props: ReferenceProofProps;
  readonly answers: ReferenceAnswers;
}

const providedProof = (value: unknown): ReferenceProof | undefined => (isReferenceProof(value) ? value : undefined);

/**
 * The proofs `daemon` provides for task, ask, topic, loop, skill, project, terminal, page and phone tokens, as one stable surface fragment for `ferret`.
 * Nothing is read here: a provider's read starts when a text holding its kind is on screen (`useReferenceAnswers`). A kind nobody
 * provides on that machine (not installed, paused, two providers) has no props, so its tokens stay text.
 */
export function useReferenceProofs(
  daemon: string | undefined,
  ferret: string | undefined,
  onNavigate: ((to: string) => void) | undefined,
): ReferenceProofs {
  const beside = useOpenBeside(daemon, ferret);
  const task = providedProof(useAppHook(daemon, referenceProofHookName('task')));
  const attention = providedProof(useAppHook(daemon, referenceProofHookName('attention')));
  const topic = providedProof(useAppHook(daemon, referenceProofHookName('topic')));
  const loop = providedProof(useAppHook(daemon, referenceProofHookName('loop')));
  const skill = providedProof(useAppHook(daemon, referenceProofHookName('skill')));
  const project = providedProof(useAppHook(daemon, referenceProofHookName('project')));
  const terminal = providedProof(useAppHook(daemon, referenceProofHookName('terminal')));
  const browser = providedProof(useAppHook(daemon, referenceProofHookName('browser')));
  const phone = providedProof(useAppHook(daemon, referenceProofHookName('phone')));
  const attachment = providedProof(useAppHook(daemon, referenceProofHookName('attachment')));
  const pull = providedProof(useAppHook(daemon, referenceProofHookName('pull')));
  return useMemo(() => {
    const proofs: ReferenceProofSet = {
      ...(task === undefined ? {} : { task }),
      ...(attention === undefined ? {} : { attention }),
      ...(topic === undefined ? {} : { topic }),
      ...(loop === undefined ? {} : { loop }),
      ...(skill === undefined ? {} : { skill }),
      ...(project === undefined ? {} : { project }),
      ...(terminal === undefined ? {} : { terminal }),
      ...(browser === undefined ? {} : { browser }),
      ...(phone === undefined ? {} : { phone }),
      ...(attachment === undefined ? {} : { attachment }),
      ...(pull === undefined ? {} : { pull }),
    };
    return {
      props: referenceProofProps({ daemonId: daemon ?? '', ferret, proofs, onNavigate, beside }),
      answers: createReferenceAnswers(proofs, ferret),
    };
  }, [
    daemon,
    ferret,
    onNavigate,
    beside,
    task,
    attention,
    topic,
    loop,
    skill,
    project,
    terminal,
    browser,
    phone,
    attachment,
    pull,
  ]);
}
