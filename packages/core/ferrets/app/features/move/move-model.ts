import { type InflightItem, type MoveRefusal, MoveRefusedBodySchema } from '../../../contract/index.ts';
import type { MoveCallFailure } from './call-failure.ts';
import { EXTENDED_CONTEXT_WINDOW } from '../../../contract/context-window.ts';
import { downgradeOf, downgradeSentence } from '../../lib/context-downgrade.ts';

export interface MoveTarget {
  readonly agent: string;
  readonly model?: string;
  readonly allowContextDowngrade: boolean;
  /**
   * The person pressed "Move now" past a refusal that named what the ferret is running. The same flag as Restart's
   * "Restart anyway": the daemon journals it and tells the ferret what was cut. Absent is false.
   */
  readonly forceInflight?: boolean;
}

export interface MoveContextInput {
  readonly currentModel: string;
  readonly currentWindow?: number;
  readonly contextTokens?: number;
  readonly targetModel: string;
}

export interface MoveContextDecision {
  readonly currentWindow?: number;
  readonly targetWindow?: number;
  readonly isDowngrade: boolean;
  readonly conversationTooLarge: boolean;
  /**
   * A DIFFERENT model was named and at least one side's window is not stated: the page says "unknown", never a guessed
   * number. A model that stays the same keeps its window, so the note would only be noise there.
   */
  readonly windowUnknown: boolean;
}

type MoveFailureKind =
  | 'context-downgrade'
  | 'preflight-refused'
  | 'conversation-unresumable'
  | 'unknown-agent'
  | 'unavailable'
  | 'wrong-harness'
  | 'unservable-model'
  | 'unusable'
  | 'not-found'
  | 'invalid'
  | 'failed'
  | 'other';

export interface MoveFailure {
  readonly kind: MoveFailureKind;
  readonly message: string;
  readonly title: string;
  readonly guidance: string;
  readonly code?: string;
  readonly suggestedModel?: string;
  /** What the preflight saw, on a refusal whose body the client carries. */
  readonly inflight?: MoveRefusal;
}

/** What becomes of one thing the ferret is running when it moves now: it ends, or (a real `fy job`) it goes on. */
type CommandFate = 'ends' | 'goes-on';

/** One line of the card: a command in plain short form, its age, and what becomes of it. */
interface CardCommand {
  /** "git clone", never the whole path. */
  readonly label: string;
  /** "48 s", "3 min", "2 h"; absent when the daemon did not say. */
  readonly age?: string;
  readonly fate: CommandFate;
  /** The command as the daemon read it, for Details. */
  readonly whole: string;
}

/** What the card says about a refused move: the commands (at most {@link CARD_LINES} shown), and what was left out. */
export interface MoveCard {
  readonly commands: readonly CardCommand[];
  readonly shown: readonly CardCommand[];
  readonly hidden: number;
  /** How many of them end if the ferret moves now. */
  readonly ending: number;
  /** The inventory could not be read at all, so nothing can be said of what runs. */
  readonly unreadable: boolean;
  /** Part of what runs could not be checked, beside commands that were read: there may be more than the card names. */
  readonly partlyUnreadable: boolean;
  /** The daemon knows the agent is in the middle of its turn (it says so even when it could not read the commands). */
  readonly midTurn: boolean;
}

const CARD_LINES = 3;

const JOB_ATTACHMENT = /^attachment to job (.+?)(?: \(.*\))?$/u;
const WORD = /^[a-z][a-z0-9-]{0,15}$/iu;

/** "git clone" from "/usr/bin/git clone https://example.test/x.git": the program and, if the next word is a plain word, it. */
export const shortCommand = (whole: string): string => {
  const words = whole.trim().split(/\s+/u);
  const program = (words[0] ?? '').split('/').pop() ?? '';
  if (program === '') return whole.trim();
  const next = words[1];
  return next !== undefined && WORD.test(next) ? `${program} ${next}` : program;
};

/** "48s" → "48 s", "3m" → "3 min", "2h" → "2 h"; anything else as the daemon wrote it. */
export const spokenAge = (age: string | undefined): string | undefined => {
  const match = age === undefined ? null : /^(\d+)([smh])$/u.exec(age);
  if (match === null) return age;
  return `${match[1]} ${match[2] === 'm' ? 'min' : match[2]}`;
};

/** "Codex has 2 background terminals Ferretry can’t see into — …": the ones nothing else names; "…, all listed above" names none. */
const UNSEEN_TERMINALS = /^Codex has (\d+)( more)? background terminals? /u;

const cardCommandOf = (item: InflightItem): CardCommand | null => {
  if (item.kind === 'turn' || item.kind === 'unreadable') return null;
  if (item.kind === 'terminal') {
    // The footer's line, "Codex counts 1 background terminal, all listed above", is no command: those are listed already.
    const unseen = UNSEEN_TERMINALS.exec(item.title);
    if (unseen === null) return null;
    const count = Number(unseen[1]);
    const label = count === 1 ? 'a background terminal' : `${count} background terminals`;
    return { label, fate: 'ends', whole: label };
  }
  const age = spokenAge(item.age);
  const attached = item.detail?.startsWith('fy job attach ') === true ? JOB_ATTACHMENT.exec(item.title) : null;
  // A job that has already ended leaves only an attachment that is exiting: nothing of it is left to end or to go on.
  if (attached !== null && item.title.includes('has already ended')) return null;
  if (attached !== null)
    return {
      label: `job ${attached[1]}`,
      ...(age === undefined ? {} : { age }),
      fate: 'goes-on',
      whole: item.detail ?? '',
    };
  // An agent command's title is "<command> — <what it is>": the first half is the command.
  const whole = item.detail ?? item.title.split(' — ')[0] ?? item.title;
  return {
    label: shortCommand(whole),
    ...(age === undefined ? {} : { age }),
    fate: 'ends',
    whole,
  };
};

/** The card's content, read off the refusal's inventory. A refusal the client carried no inventory for reads as unreadable. */
export const moveCardOf = (refusal: MoveRefusal | undefined): MoveCard => {
  const commands = (refusal?.items ?? []).flatMap(item => {
    const command = cardCommandOf(item);
    return command === null ? [] : [command];
  });
  return {
    commands,
    shown: commands.slice(0, CARD_LINES),
    hidden: Math.max(0, commands.length - CARD_LINES),
    ending: commands.filter(command => command.fate === 'ends').length,
    unreadable: refusal === undefined || commands.length === 0,
    partlyUnreadable: (refusal?.items ?? []).some(item => item.kind === 'unreadable'),
    midTurn: (refusal?.items ?? []).some(item => item.kind === 'turn'),
  };
};

/**
 * The window a model NAME states: only the `[1m]` selector does (a million tokens). Any other name states none, and the
 * answer is UNKNOWN — the name carries no window, and a guessed 200,000 made a 1M model read five times too full. The
 * daemon (`windowOf`) knows the real number and refuses a smaller window itself.
 */
export const contextWindowForModel = (model: string): number | undefined =>
  model.trim().toLowerCase().includes('[1m]') ? EXTENDED_CONTEXT_WINDOW : undefined;

export const oneMillionVariant = (model: string): string => {
  const value = model.trim();
  if (value === '' || value.toLowerCase().includes('[1m]')) return value;
  return `${value}[1m]`;
};

export const withoutOneMillionVariant = (model: string): string => model.replace(/\[1m\]/giu, '').trim();

/** The no-catalog fallback: current, larger and smaller variants. */
export const moveModelSuggestions = (currentModel: string): readonly string[] =>
  [...new Set([currentModel.trim(), oneMillionVariant(currentModel), withoutOneMillionVariant(currentModel)])].filter(
    value => value !== '',
  );

export const moveTarget = (agent: string, model: string, allowContextDowngrade = false): MoveTarget | null => {
  const normalizedAgent = agent.trim();
  if (normalizedAgent === '') return null;
  const normalizedModel = model.trim();
  return {
    agent: normalizedAgent,
    ...(normalizedModel === '' ? {} : { model: normalizedModel }),
    allowContextDowngrade,
  };
};

export const moveContextDecision = ({
  currentModel,
  currentWindow,
  contextTokens,
  targetModel,
}: MoveContextInput): MoveContextDecision => {
  const resolvedCurrentWindow = currentWindow ?? contextWindowForModel(currentModel);
  const targetWindow = contextWindowForModel(targetModel);
  return {
    ...(resolvedCurrentWindow === undefined ? {} : { currentWindow: resolvedCurrentWindow }),
    ...(targetWindow === undefined ? {} : { targetWindow }),
    isDowngrade:
      targetWindow !== undefined && resolvedCurrentWindow !== undefined && targetWindow < resolvedCurrentWindow,
    conversationTooLarge: targetWindow !== undefined && contextTokens !== undefined && contextTokens > targetWindow,
    windowUnknown:
      targetModel.trim() !== '' &&
      targetModel.trim() !== currentModel.trim() &&
      (targetWindow === undefined || resolvedCurrentWindow === undefined),
  };
};

/**
 * A non-empty model records a model selection, whereas an omitted target asks the account planner for its default.
 * That can be a real runtime change even when the account name is unchanged, so it must reach the daemon gate.
 */
export const moveHasRuntimeChange = (currentAgent: string, currentModel: string, target: MoveTarget | null): boolean =>
  target !== null &&
  (target.agent !== currentAgent ||
    (target.model === undefined ? currentModel.trim() !== '' : target.model.trim() !== currentModel.trim()));

/** Accepts the daemon's refusal prose: a `use --model` hint or `serves <model> with a N-token window`. */
export const modelFromDowngradeError = (message: string): string | null => {
  const explicit = message.match(/use --model\s+([^\s]+\[1m\])/iu)?.[1];
  if (explicit !== undefined) return explicit;
  const served = message.match(/\bserves\s+([^\s]+)\s+with a\s+[\d,]+-token window/iu)?.[1];
  return served === undefined ? null : oneMillionVariant(served);
};

const UNKNOWN_WINDOW_TITLE = 'Ferretry couldn’t read the new context window';

const FAILURE_COPY: Readonly<Record<MoveFailureKind, readonly [title: string, guidance: string]>> = {
  'context-downgrade': [
    'Ferretry refused a smaller context window',
    'Use a larger model, or explicitly accept that this conversation may outgrow the target window.',
  ],
  'preflight-refused': [
    'This move was refused',
    'Nothing changed. Let the work finish, or stop the ferret on purpose, then try again.',
  ],
  'conversation-unresumable': [
    'The conversation can’t go with it',
    'Nothing changed. Choose a login that keeps its conversations where Ferretry can find them, or restart this ferret and choose Start fresh.',
  ],
  'unknown-agent': ['Unknown login', 'Check the name against the logins on this machine.'],
  unavailable: ['That login is unavailable', 'Choose a login that has room left and can start on this machine.'],
  'wrong-harness': [
    'That login is for a different CLI',
    'A move stays on the same CLI. Pick a login of this ferret’s own CLI, or use Move to the other CLI.',
  ],
  'unservable-model': [
    'That login can’t serve this model',
    'Nothing changed. Pick a model the login offers, or take the login’s usual model.',
  ],
  unusable: ['This ferret cannot be moved safely', 'Repair or recover the ferret’s files before trying again.'],
  'not-found': ['Ferret not found', 'Refresh the list of ferrets; this one may have been removed.'],
  invalid: ['Invalid ferret identity', 'Go back to the list of ferrets and open it again.'],
  failed: ['The move did not complete', 'Look at the ferret and the report of the move before you try again.'],
  other: ['The move failed', 'Read the reason, then try again once it is fixed.'],
};

const kindForCode = (code: string | undefined): MoveFailureKind => {
  switch (code) {
    case 'context_downgrade_refused':
      return 'context-downgrade';
    case 'move_refused':
      return 'preflight-refused';
    case 'conversation_unresumable':
      return 'conversation-unresumable';
    case 'unknown_agent':
      return 'unknown-agent';
    case 'agent_unavailable':
      return 'unavailable';
    case 'harness_mismatch':
      return 'wrong-harness';
    case 'unservable_model':
      return 'unservable-model';
    case 'session_unusable':
      return 'unusable';
    case 'not-found':
      return 'not-found';
    case 'invalid_session_id':
      return 'invalid';
    case 'session_move_failed':
      return 'failed';
    default:
      return 'other';
  }
};

/** Classifies only typed daemon codes; transport and unexpected errors remain generic. */
export const moveFailure = (error: MoveCallFailure): MoveFailure => {
  const kind = kindForCode(error.code);
  const [fixedTitle, guidance] = FAILURE_COPY[kind];
  const suggestedModel = kind === 'context-downgrade' ? modelFromDowngradeError(error.message) : null;
  const refused = kind === 'preflight-refused' ? MoveRefusedBodySchema.safeParse(error.body) : undefined;
  const inflight = refused?.success === true ? refused.data.inflight : undefined;
  // The daemon's sentence names an API field and a CLI flag, neither of which a person can use here, so a downgrade
  // is said from its numbers in plain words.
  const downgrade = kind === 'context-downgrade' ? downgradeOf(error) : null;
  const shown = kind === 'context-downgrade' ? downgradeSentence(downgrade, 'Moving') : error.message;
  // Without numbers the daemon could not read the new window, so "a smaller window" would claim more than is known.
  const title = kind === 'context-downgrade' && downgrade === null ? UNKNOWN_WINDOW_TITLE : fixedTitle;
  return {
    kind,
    message: shown,
    title,
    guidance,
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(suggestedModel === null ? {} : { suggestedModel }),
    ...(inflight === undefined ? {} : { inflight }),
  };
};
