/**
 * INSIGHTS › "What is left, all logins together": the top of Insights, drawn by the same shared part as the first page's card
 * (`QuotaTogether`), from the same pure function (`quotaTogether`, Logins' contract) over `GET /v1/logins` and nothing else.
 *
 * Insights covers several computers, so there is ONE BLOCK PER COMPUTER, named when there is more than one. Nothing is ever added up
 * across computers: the same account can be signed in on two of them, and adding would count it twice. A computer that does not
 * answer says so in its own block; the others stand.
 *
 * It reads once when the page opens (and again for another set of computers). No timer, no new route, nothing stored.
 */
import { LoginUsage, QuotaTogether, TogetherRowsHeading } from '@ferretry/app/ui';
import { type LoginList, LoginListSchema, PAUSED_COUNTED, quotaTogether } from '@ferretry/plugin-logins/contract';
import { useEffect, useState } from 'react';
import type { DaemonConnection, UsageClient } from '../../shell.ts';
import { type AnalyticsMachine, readEveryMachine } from './analytics-fanout.ts';

/** Reads one machine's logins. */
export type LoginsRequest = (connection: DaemonConnection) => Promise<LoginList>;

/** The default read: this daemon's own `GET /v1/logins`. */
export const fetchLogins = async (client: UsageClient): Promise<LoginList> =>
  LoginListSchema.parse(await client.call('GET /v1/logins'));

type Read = { readonly status: 'answered'; readonly list: LoginList } | { readonly status: 'failed' };

export interface QuotaTogetherSectionProps {
  readonly machines: readonly AnalyticsMachine[];
  readonly request: LoginsRequest;
  readonly now: () => Date;
  /** The zone times are said in: the one Insights is drawn in. */
  readonly timeZone?: string;
}

export function QuotaTogetherSection({ machines, request, now, timeZone }: QuotaTogetherSectionProps) {
  const [reads, setReads] = useState<ReadonlyMap<string, Read>>(new Map());
  const key = machines.map(machine => machine.connection.daemonId).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: another set of computers starts the read over
  useEffect(() => {
    let live = true;
    setReads(new Map());
    void readEveryMachine(machines, request, outcome => {
      if (!live) return;
      const read: Read =
        outcome.status === 'answered' ? { status: 'answered', list: outcome.value } : { status: 'failed' };
      setReads(previous => new Map(previous).set(outcome.machine.connection.daemonId, read));
    });
    return () => {
      live = false;
    };
  }, [key, request]);

  const named = machines.length > 1;
  return (
    <section
      aria-label="What is left, all logins together"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3"
      data-quota-together=""
    >
      <h3 className="m-0 text-cell font-semibold text-fg">What is left</h3>
      {machines.map(machine => {
        const id = machine.connection.daemonId;
        const read = reads.get(id);
        const label = named ? `${machine.name}: ` : '';
        if (read === undefined)
          return (
            <p className="m-0 text-meta text-muted" key={id} role="status">
              {label}Reading your logins…
            </p>
          );
        if (read.status === 'failed')
          return (
            <p className="m-0 text-meta text-muted" key={id} role="status">
              {label}Could not read your logins just now.
            </p>
          );
        const together = quotaTogether(read.list.logins, now().getTime(), timeZone);
        if (together.kinds.length === 0)
          return (
            <p className="m-0 text-meta text-muted" key={id}>
              {label}No login has a week measured yet.
            </p>
          );
        // Each login's own bar, lowest first, under the block of its computer.
        const members = together.kinds.flatMap(kind => kind.members).sort((a, b) => a.left - b.left);
        return (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1" key={id}>
            <QuotaTogether kinds={together.kinds} note={together.note} {...(named ? { computer: machine.name } : {})} />
            {members.length === 0 ? null : (
              <>
                <TogetherRowsHeading />
                <ul className="m-0 grid min-w-0 list-none grid-cols-[minmax(0,1fr)] gap-3 p-0">
                  {members.map(member => (
                    <li className="min-w-0" key={member.id}>
                      <LoginUsage
                        name={member.name}
                        tightest
                        week={{ left: member.left, ...(member.resets === undefined ? {} : { resets: member.resets }) }}
                        {...(member.fiveLeft === undefined ? {} : { fiveHour: { left: member.fiveLeft } })}
                        {...(member.fiveHour === undefined && member.weekWords === undefined
                          ? {}
                          : { detail: member.fiveHour ?? member.weekWords })}
                        {...(member.paused === true ? { state: <span>{PAUSED_COUNTED}</span> } : {})}
                      />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
