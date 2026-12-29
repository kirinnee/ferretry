/**
 * WHERE THE BOARD LIVES in the app: the addresses of this plugin's own screens (`board/:project?`, `task/:id`) and the
 * few other screens a task links to. Those screens are per daemon, so an address is `/d/<daemon>/<screen path>`.
 *
 * This half is built once per daemon and knows its machine only as THIS_MACHINE, a placeholder; the daemon that
 * matters is the one in the address the reader is on (the router's own source of truth), so a builder reads it from
 * there. Outside a daemon's address (a unit test with no document) there is nothing to prefix and the bare path comes
 * back.
 */
import { taskBesideAddress } from '@ferretry/app';
import { TASK_ID_PATTERN } from '../../contract/index.ts';
import type { DaemonId } from './machine.ts';

const DAEMON_ADDRESS = /^\/d\/([^/]+)(?:\/|$)/;
const TASK_ADDRESS = /^\/d\/([^/]+)\/task\/([^/?#]+)$/u;

/** The daemon part of the address bar as it is written there, or undefined when it is under none. */
const daemonHere = (): string | undefined => {
  const pathname = (globalThis as { readonly location?: { readonly pathname?: string } }).location?.pathname ?? '';
  return DAEMON_ADDRESS.exec(pathname)?.[1];
};

/** `/d/<daemon>` for the daemon the address bar is under, or '' when it is under none. */
const daemonPrefix = (): string => {
  const daemon = daemonHere();
  return daemon === undefined ? '' : `/d/${daemon}`;
};

/** `/d/<daemon>` for the named machine, else for the one the address bar is under. */
const daemonAddress = (daemon: string | undefined): string =>
  daemon === undefined ? daemonPrefix() : `/d/${encodeURIComponent(daemon)}`;

/** The board. */
export const boardPath = (_daemonId?: DaemonId, daemon?: string): string => `${daemonAddress(daemon)}/board`;
/**
 * One task on its own page. `daemon` names the machine the link is for (an app hook is built for one daemon); without
 * it the page is under the daemon the address bar is under.
 */
export const taskPagePath = (taskId: string, daemon?: string): string =>
  `${daemonAddress(daemon)}/task/${encodeURIComponent(taskId)}`;
/** A task's design, on the task's own page. */
export const designTabPath = (taskId: string): string => `${taskPagePath(taskId)}?tab=design`;
/** One page of a task's design, on the task's own page (`use-doc-place.ts` reads `page`). */
export const designPagePath = (taskId: string, page: string): string =>
  `${taskPagePath(taskId)}?${new URLSearchParams({ tab: 'design', page }).toString()}`;
/** The machine and the task a task's own address names, or undefined for any other address. */
export const taskOfPath = (to: string): { readonly daemon: string; readonly task: string } | undefined => {
  const [, daemon, id] = TASK_ADDRESS.exec(to) ?? [];
  const task = id?.toUpperCase();
  return daemon === undefined || task === undefined || !TASK_ID_PATTERN.test(task)
    ? undefined
    : { daemon: decodeURIComponent(daemon), task };
};
/** One task open beside its ferret's chat: where a wide page that has no chat of its own (the Board) sends a press. */
export const taskBesidePath = (taskId: string, ferret: string): string => {
  const daemon = daemonHere();
  return daemon === undefined
    ? taskPagePath(taskId)
    : taskBesideAddress({ daemon: decodeURIComponent(daemon), ferret, task: taskId });
};
/** A ferret's chat, owned by Conversation (`ferrets/:ferret/chat`). */
export const ferretPath = (_daemonId: DaemonId | undefined, ferret: string): string =>
  `${daemonPrefix()}/ferrets/${encodeURIComponent(ferret)}/chat`;
/** Ferrets' New ferret page with a folder filled in (`/new?folder=`). */
export const newFerretPath = (folder: string): string => `${daemonPrefix()}/new?folder=${encodeURIComponent(folder)}`;
/** One ask in the Agenda, opened at its ferret's agenda (`agenda/:ferret/:ask`, the screen a buzz lands on). */
export const agendaAskPath = (ferret: string, ask: string, daemon?: string): string =>
  `${daemonAddress(daemon)}/agenda/${encodeURIComponent(ferret)}/${encodeURIComponent(ask)}`;
