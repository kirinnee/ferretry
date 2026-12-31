/** What every Lessons screen reads through: the lesson routes of the daemon on screen, and how a failure is said. */
import { DaemonCallError, daemonOfClient, type Read, type ReadCall, useRead } from '@ferretry/app';
import { type EndpointsClient, endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { LESSONS_APPLY_CONFLICT_CODE, LessonsEndpoints, type LessonsFerret } from '../../contract/index.ts';

export interface LessonsConnection {
  /** A stable identity for the daemon on screen: a switch of daemon starts a view from nothing. */
  readonly key: string;
  readonly api: EndpointsClient<typeof LessonsEndpoints>;
  /** The machine this connection reaches, for the page's line to lead to its ferret. */
  readonly daemon?: string | undefined;
}

export const lessonsConnection = (key: string, client: Pick<PluginClient, 'call'>): LessonsConnection => ({
  key,
  api: endpointsClient(LessonsEndpoints, client),
  daemon: daemonOfClient(client),
});

/** One read of the lessons of the machine on screen. */
export const useLessonsRead = <Value>(
  { api }: LessonsConnection,
  read: (api: LessonsConnection['api'], call: ReadCall) => Promise<Value>,
  options?: Parameters<typeof useRead<Value>>[2],
): Read<Value> => useRead(call => read(api, call), [api], options);

/** The ferret directory: `null` until the first read answers, and for a daemon that cannot answer it. */
export const useLessonsFerrets = (connection: LessonsConnection): readonly LessonsFerret[] | null =>
  useLessonsRead(connection, (api, call) => api.directory(call)).value ?? null;

/** The daemon refused an apply because the file moved since its preview. */
export const isApplyConflict = (reason: unknown): boolean =>
  reason instanceof DaemonCallError && reason.status === 409 && reason.code === LESSONS_APPLY_CONFLICT_CODE;

/** A failure as one sentence a reader can act on. */
export const lessonsErrorMessage = (reason: unknown): string =>
  reason instanceof Error ? reason.message : 'Lessons are unavailable on this daemon.';
