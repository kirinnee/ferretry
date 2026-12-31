/** What every Lessons screen reads through: the lesson routes of the daemon on screen, and how a failure is said. */
import { DaemonCallError, daemonOfClient, type Read, type ReadCall, useKeptRead } from '@ferretry/app';
import { type EndpointsClient, endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { LESSONS_APPLY_CONFLICT_CODE, LessonsEndpoints, type LessonsFerret } from '../../contract/index.ts';

type LessonsClient = Pick<PluginClient, 'call'>;

export interface LessonsConnection {
  /** A stable identity for the daemon on screen: a switch of daemon starts a view from nothing. */
  readonly key: string;
  readonly api: EndpointsClient<typeof LessonsEndpoints>;
  readonly client: LessonsClient;
  /** The machine this connection reaches, for the page's line to lead to its ferret. */
  readonly daemon?: string | undefined;
}

export const lessonsConnection = (key: string, client: LessonsClient): LessonsConnection => ({
  key,
  api: endpointsClient(LessonsEndpoints, client),
  client,
  daemon: daemonOfClient(client),
});

/** A lesson read with what this device keeps of it shown first. */
export const useLessonsRead = <Value>(
  { client }: LessonsConnection,
  read: (api: LessonsConnection['api'], call: ReadCall) => Promise<Value>,
  options?: Parameters<typeof useKeptRead<LessonsClient, Value>>[3],
): Read<Value> => useKeptRead(client, (from, call) => read(endpointsClient(LessonsEndpoints, from), call), [], options);

/** The ferret directory: `null` until the first read answers, and for a daemon that cannot answer it. */
export const useLessonsFerrets = (connection: LessonsConnection): readonly LessonsFerret[] | null =>
  useLessonsRead(connection, (api, call) => api.directory(call)).value ?? null;

/** The daemon refused an apply because the file moved since its preview. */
export const isApplyConflict = (reason: unknown): boolean =>
  reason instanceof DaemonCallError && reason.status === 409 && reason.code === LESSONS_APPLY_CONFLICT_CODE;

/** A failure as one sentence a reader can act on. */
export const lessonsErrorMessage = (reason: unknown): string =>
  reason instanceof Error ? reason.message : 'Lessons are unavailable on this daemon.';
