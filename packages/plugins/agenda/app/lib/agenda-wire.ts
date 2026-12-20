/**
 * WHERE AGENDA'S ROUTES LIVE on the daemon, spelled once as the route keys this half calls through its client. Every
 * machine this app talks to offers the whole agenda, so nothing here asks a machine what it can do first.
 *
 * One literal per route: the client refuses a key no compiled manifest declares, and the shell's manifest-match test
 * reads these against the Asks and Agenda manifests. The ask READS (`GET /v1/agenda/asks…`) are spelled in `ask-find.ts`,
 * the one seam they go through.
 */

/** `POST` one owner act on a ferret's ask (an answer, a skip, a snooze): the daemon's existing answer route. */
export const SESSION_AGENDA_ACT = 'POST /v1/ferrets/:ferretId/agenda';
/** `POST` one owner act on the machine's own ask. */
export const MACHINE_AGENDA_ACT = 'POST /v1/machine/agenda';
/** One E7a agenda object (Asks' own route): its words, its rounds and the current action. */
export const AGENDA_ONE = 'GET /v1/agendas/:id';
/** The owner's reply to the current round of an E7a agenda, under the etag its read returned. */
export const AGENDA_ANSWER = 'POST /v1/agendas/:id/answer';
/** Dismiss the agent ferrets' backlog. */
export const AGENDA_CLEAR_AGENTS = 'POST /v1/agenda/clear-agents';
/** One ferret's Agenda mode switch. */
export const AGENDA_MODE = 'PATCH /v1/ferrets/:ferretId/agenda-mode';
/** The owner opened an ask: its buzz is spent on every device. */
export const PUSH_SEEN = 'POST /v1/push/seen';
/** The ferrets of this machine (Ferrets', a need of Agenda). */
export const FERRETS_LIST = 'GET /v1/ferrets';

/** One topic with the agendas on it, open ones first (Asks'). */
export const TOPIC_ONE = 'GET /v1/topics/:id';
/** The machine's security log (Gate's): the Log place shows its latest records. */
export const AUDIT_LIST = 'GET /v1/audit';
/** One search over every task and agenda item (Conversation's; the index is Asks' and Board's own). */
export const WORK_SEARCH = 'GET /v1/search';

/** The version a topic's last whole write replaced (Asks'): what the "What changed" control compares the topic with. */
export const TOPIC_PREVIOUS = 'GET /v1/topics/:id/previous';
/** The version an agenda's last whole write replaced (Asks'). */
export const AGENDA_PREVIOUS = 'GET /v1/agendas/:id/previous';

/** What happened to tasks across a project, or one topic's tasks, newest first (Board's): the Log's task history. */
export const BOARD_HISTORY = 'GET /v1/board/history';
