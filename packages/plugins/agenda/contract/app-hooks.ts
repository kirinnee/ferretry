/**
 * THE APP HOOKS AGENDA OFFERS (§5.2; `@ferretry/app`'s `useAppHook`, a provider's `shell.hooks`).
 *
 * An ask about a task is Agenda's to draw and Board's to act on: a notice's tasks carry Start and Close, and `&F12` in an
 * ask's words links to the task. Those writes, reads and pages are Board's, and neither half imports the other: Agenda
 * OFFERS the two task hooks below and the plugin that holds the tasks PROVIDES them, each over its own client on one
 * daemon. The names and the shapes are the whole agreement; Agenda narrows what it is given before it reads it.
 *
 * FAIL CLOSED. With no provider (Board not installed, not allowed on that daemon, or two plugins providing one name),
 * Agenda draws the ask as it does without one: Start and Close refused with the reason and `&F12` stays prose. The provider's daemon route is the authority on every write; nothing here is.
 *
 * The values are plain data and functions (no framework type: this is a contract).
 */

/** A notice's Start and Close: the task writes an ask makes. */
export const AGENDA_TASK_ANSWER_HOOK = 'agenda.card-answer' as const;
/** Whether `&F12` in an ask's words is a task, and where it opens. */
export const AGENDA_TASK_REFERENCE_HOOK = 'agenda.card-reference' as const;

/**
 * The owner opened an ask here: its alerts come down on this device and, through the daemon, on the others. The alert
 * lines on this device are Access's, so Agenda says WHEN and Access provides the hook; the machine's seen mark
 * (`POST /v1/push/seen`) is Agenda's route, so Agenda hands Access the call to make and Access decides where in
 * closing its lines to make it (its own lines first, then the tags the machine's answer names).
 */
export const AGENDA_ITEM_OPENED_HOOK = 'agenda.item-opened' as const;

/** Tells the machine the ask was opened; answers the tags it names. Rejects when the machine could not be told. */
export type AgendaSeenMark = () => Promise<{ readonly cleared: boolean; readonly tags: readonly string[] }>;

/**
 * `agenda.item-opened`: told the ferret (board id), the ask (`A3`) that was opened and the machine's seen mark. Best
 * effort: it never rejects.
 */
export type AgendaItemOpened = (ferret: string, ask: string, seen: AgendaSeenMark) => Promise<unknown>;

/** A task write's answer: done, or the refusal in words (`status` 0 when the request got no answer). */
export type AgendaTaskWrite<Value = undefined> =
  | ({ readonly ok: true } & (Value extends undefined ? unknown : { readonly value: Value }))
  | { readonly ok: false; readonly status: number; readonly message: string };

/** One task as the provider last read it. The same object until it changes. */
export interface AgendaCardView {
  readonly status: 'idle' | 'loading' | 'ready' | 'failed';
  /** The board answered and has no such task. */
  readonly missing: boolean;
  readonly title?: string | undefined;
}

/** `agenda.card-answer`: the tasks of the daemon the provider was built for, by id (`F12`). */
export interface AgendaTaskAnswer {
  readonly subscribe: (listener: () => void) => () => void;
  /** Keeps `task` read and live until the returned release is called. */
  readonly watch: (card: string) => () => void;
  readonly card: (card: string) => AgendaCardView;
  /** Starts a ferret on the task (or names the one that holds it); `key` makes a retry of one click the same request. */
  readonly start: (
    card: string,
    key: string,
  ) => Promise<AgendaTaskWrite<{ readonly started: boolean; readonly ferret: string }>>;
  /** Drops the task with the reason the board records. */
  readonly drop: (card: string, reason: string) => Promise<AgendaTaskWrite>;
}

/** `agenda.card-reference`: the proof behind a `&F12` and where it opens. */
export interface AgendaTaskReference {
  readonly subscribe: (listener: () => void) => () => void;
  /** Keeps the proof read and live until the returned release is called. */
  readonly watch: () => () => void;
  /** Whether an id is a task on this daemon, as last read (a new function when that changes). Syntax is not proof. */
  readonly proves: () => (id: string) => boolean;
  /** The task's page. */
  readonly href: (id: string) => string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const functions = (value: unknown, names: readonly string[]): boolean =>
  isRecord(value) && names.every(name => typeof value[name] === 'function');

/** A provided value is read only when it has the shape: anything else is no provider. */
export const isAgendaTaskAnswer = (value: unknown): value is AgendaTaskAnswer =>
  functions(value, ['subscribe', 'watch', 'card', 'start', 'drop']);
export const isAgendaTaskReference = (value: unknown): value is AgendaTaskReference =>
  functions(value, ['subscribe', 'watch', 'proves', 'href']);

export const isAgendaItemOpened = (value: unknown): value is AgendaItemOpened => typeof value === 'function';

/**
 * THE DECLARATION: every app hook Agenda offers, each with the narrowing that says a provided value has its shape. The
 * `app-hooks` check (`scripts/validate/app-hooks.ts`) pairs this record with what the compiled-in halves provide, and
 * fails the build when a hook has no provider, has two, is provided under a name nobody offers (a renamed hook), or is
 * built into a value that does not pass its narrowing. At run time the shell gives such a hook as `undefined` and Agenda
 * draws without it, so without the check a rename or a second provider would switch a task answer off unseen.
 */
export const AGENDA_APP_HOOKS = {
  [AGENDA_TASK_ANSWER_HOOK]: isAgendaTaskAnswer,
  [AGENDA_TASK_REFERENCE_HOOK]: isAgendaTaskReference,
  [AGENDA_ITEM_OPENED_HOOK]: isAgendaItemOpened,
} as const;
export type AgendaAppHook = keyof typeof AGENDA_APP_HOOKS;
