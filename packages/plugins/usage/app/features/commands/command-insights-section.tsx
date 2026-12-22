import { useEffect, useState } from 'react';
import type { CommandInsights } from '../../../contract/index.ts';
import type { DaemonConnection } from '../../shell.ts';
import { type AnalyticsMachine, readEveryMachine } from '../analytics/analytics-fanout.ts';
import { type CommandMachine, CommandInsightsView } from './command-insights.tsx';

/** Reads one machine's answer for the days `from`..`to`; the page hands in the reader that knows each machine's client. */
export type CommandRequest = (daemon: DaemonConnection, from: string, to: string) => Promise<CommandInsights>;

/**
 * WHAT EACH KIND OF COMMAND COST IN THE PERIOD the Insights overview shows (`days`, counted in the reader's zone), asked of
 * every machine on its own: one that is slow or silent is named and the others are shown.
 */
export function CommandInsightsSection({
  machines,
  request,
  days,
}: {
  readonly machines: readonly AnalyticsMachine[];
  readonly request: CommandRequest;
  readonly days: readonly string[];
}) {
  const [reads, setReads] = useState<readonly CommandMachine[]>([]);
  const from = days[0];
  const to = days[days.length - 1];
  useEffect(() => {
    if (from === undefined || to === undefined) return;
    let current = true;
    const settle = (id: string, name: string, read: CommandMachine['read']): void => {
      if (current) setReads(previous => [...previous.filter(machine => machine.id !== id), { id, name, read }]);
    };
    setReads(
      machines.map(machine => ({ id: machine.connection.daemonId, name: machine.name, read: { kind: 'loading' } })),
    );
    void readEveryMachine(
      machines,
      connection => request(connection, from, to),
      outcome =>
        settle(
          outcome.machine.connection.daemonId,
          outcome.machine.name,
          outcome.status === 'answered'
            ? { kind: 'ready', insights: outcome.value }
            : { kind: 'refused', why: outcome.error },
        ),
    );
    return () => {
      current = false;
    };
  }, [from, machines, request, to]);
  const order = (machine: CommandMachine): number =>
    machines.findIndex(known => known.connection.daemonId === machine.id);
  return <CommandInsightsView machines={[...reads].sort((left, right) => order(left) - order(right))} />;
}
