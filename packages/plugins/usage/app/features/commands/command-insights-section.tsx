import { useEffect, useRef, useState } from 'react';
import type { CommandInsights } from '../../../contract/index.ts';
import type { DaemonConnection } from '../../shell.ts';
import { type AnalyticsMachine, readEveryMachine } from '../analytics/analytics-fanout.ts';
import { type CommandMachine, CommandInsightsView } from './command-insights.tsx';

/** Reads one machine's answer for the days `from`..`to`; the page hands in the reader that knows each machine's client. */
export type CommandRequest = (daemon: DaemonConnection, from: string, to: string) => Promise<CommandInsights>;

/**
 * WHAT EACH KIND OF COMMAND COST IN THE PERIOD the Insights overview shows (`days`, counted in the reader's zone), asked of
 * every machine on its own: one that is slow or silent is named and the others are shown.
 *
 * ONE effect decides what to read and how. A new period or new machines is a FIRST read: the rows are cleared to "reading". The
 * page finishing a read again (`refreshedAt` moves on) is a QUIET read, even when the days moved on with it at midnight: the rows
 * on screen stay until a machine answers, and one that does not answer keeps its old rows and says since when. The page's own
 * first stamp is not a refresh. A read that is no longer the latest is dropped, never shown.
 */
export function CommandInsightsSection({
  machines,
  request,
  days,
  refreshedAt,
  zone = 'UTC',
  now = Date.now,
}: {
  readonly machines: readonly AnalyticsMachine[];
  readonly request: CommandRequest;
  readonly days: readonly string[];
  /** When the page last finished reading its sessions again (epoch ms). */
  readonly refreshedAt?: number;
  /** The zone the "since" time is told in. */
  readonly zone?: string;
  /** The clock a read is stamped with when its answer arrives. */
  readonly now?: () => number;
}) {
  const [reads, setReads] = useState<readonly CommandMachine[]>([]);
  const from = days[0];
  const to = days[days.length - 1];
  const period = `${String(from)}|${String(to)}`;
  const last = useRef<{
    readonly period: string;
    readonly stamp: number | undefined;
    readonly machines: unknown;
    readonly request: unknown;
  } | null>(null);
  const generation = useRef(0);
  // The clock is read when an answer arrives; a new function from the caller is not a reason to read again.
  const clock = useRef(now);
  clock.current = now;
  useEffect(
    () => () => {
      generation.current += 1;
      // A development build runs this effect twice: the second run must read again, so what the first remembered is forgotten.
      last.current = null;
    },
    [],
  );
  useEffect(() => {
    if (from === undefined || to === undefined) return;
    const before = last.current;
    last.current = { period, stamp: refreshedAt, machines, request };
    const sameInputs = before !== null && before.machines === machines && before.request === request;
    // The first stamp is the page finishing its own first read, not a refresh: the read in hand goes on.
    if (sameInputs && before.period === period && before.stamp === undefined && refreshedAt !== undefined) return;
    const quiet = sameInputs && before.stamp !== undefined && refreshedAt !== undefined && before.stamp !== refreshedAt;
    if (sameInputs && !quiet && before.period === period) return;
    generation.current += 1;
    const mine = generation.current;
    const settle = (machine: AnalyticsMachine, read: CommandMachine['read'] | 'keep-stale'): void => {
      if (mine !== generation.current) return;
      const id = machine.connection.daemonId;
      setReads(previous => {
        const old = previous.find(each => each.id === id);
        const next: CommandMachine =
          read === 'keep-stale'
            ? old?.read.kind === 'ready'
              ? { ...old, read: { ...old.read, staleSince: old.read.staleSince ?? old.read.at } }
              : { id, name: machine.name, read: { kind: 'refused', why: 'it did not answer' } }
            : { id, name: machine.name, read };
        return [...previous.filter(each => each.id !== id), next];
      });
    };
    if (!quiet)
      setReads(
        machines.map(machine => ({ id: machine.connection.daemonId, name: machine.name, read: { kind: 'loading' } })),
      );
    void readEveryMachine(
      machines,
      connection => request(connection, from, to),
      outcome =>
        settle(
          outcome.machine,
          outcome.status === 'answered'
            ? { kind: 'ready', insights: outcome.value, at: clock.current() }
            : quiet
              ? 'keep-stale'
              : { kind: 'refused', why: outcome.error },
        ),
    );
  }, [period, from, to, machines, request, refreshedAt]);
  const order = (machine: CommandMachine): number =>
    machines.findIndex(known => known.connection.daemonId === machine.id);
  return <CommandInsightsView machines={[...reads].sort((left, right) => order(left) - order(right))} zone={zone} />;
}
