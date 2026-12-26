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
import { daemonSettingsHref } from '@ferretry/app';
import { LoginUsage, QuotaTogether, TogetherRowsHeading, TogetherSaid, useTogetherCheck } from '@ferretry/app/ui';
import {
  checkTogetherKind,
  type LoginList,
  LoginListSchema,
  type LoginView,
  LoginViewSchema,
  PAUSED_COUNTED,
  quotaTogether,
  signInsHash,
} from '@ferretry/plugin-logins/contract';
import { useEffect, useState } from 'react';
import type { DaemonConnection, UsageClient } from '../../shell.ts';
import { type AnalyticsMachine, readEveryMachine } from './analytics-fanout.ts';
import { analyticsErrorMessage } from './analytics-response-view.tsx';

/** Reads one machine's logins. */
export type LoginsRequest = (connection: DaemonConnection) => Promise<LoginList>;

/** The default read: this daemon's own `GET /v1/logins`. */
export const fetchLogins = async (client: UsageClient): Promise<LoginList> =>
  LoginListSchema.parse(await client.call('GET /v1/logins'));

/** A person's "Check now" on one login of one computer: `POST /v1/logins/:loginId/check`. Only a press calls it. */
export type LoginCheck = (connection: DaemonConnection, loginId: string) => Promise<LoginView>;

/** The default check: this daemon's own route, the one Logins' Check now button uses. */
export const checkLoginOn = async (client: UsageClient, loginId: string): Promise<LoginView> =>
  LoginViewSchema.parse(await client.call('POST /v1/logins/:loginId/check', { params: { loginId }, body: {} }));

type Read = { readonly status: 'answered'; readonly list: LoginList } | { readonly status: 'failed' };

export interface QuotaTogetherSectionProps {
  readonly machines: readonly AnalyticsMachine[];
  readonly request: LoginsRequest;
  /** What a press of "Check now" does on a computer; absent: no button, the line sends a person to Logins. */
  readonly checkLogin?: LoginCheck;
  readonly now: () => Date;
  /** The zone times are said in: the one Insights is drawn in. */
  readonly timeZone?: string;
}

export function QuotaTogetherSection({ machines, request, checkLogin, now, timeZone }: QuotaTogetherSectionProps) {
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
        return (
          <MachineBlock
            checkLogin={checkLogin}
            key={id}
            machine={machine}
            named={named}
            now={now}
            reload={async () => {
              const fresh = await request(machine.connection);
              setReads(previous => new Map(previous).set(id, { status: 'answered', list: fresh }));
            }}
            together={together}
          />
        );
      })}
    </section>
  );
}

interface MachineBlockProps {
  readonly machine: AnalyticsMachine;
  readonly named: boolean;
  readonly together: ReturnType<typeof quotaTogether>;
  readonly checkLogin: LoginCheck | undefined;
  readonly now: () => Date;
  /** Read THIS computer's logins once more (the others are not asked). */
  readonly reload: () => Promise<void>;
}

/** One computer's block: its kinds, the button under a kind with no number, and each login's own bar. */
function MachineBlock({ machine, named, together, checkLogin, now, reload }: MachineBlockProps) {
  const link = daemonSettingsHref(machine.connection.daemonId, 'logins', 'logins');
  // One press reads this computer's logins of that kind, then this computer's list once more; the other computers' blocks stand.
  const check = useTogetherCheck(async kindId => {
    const kind = together.kinds.find(each => each.id === kindId);
    const said = await checkTogetherKind(
      kind?.checkIds ?? [],
      {
        check: loginId =>
          checkLogin === undefined
            ? Promise.reject(new Error('No check is wired here.'))
            : checkLogin(machine.connection, loginId),
        said: analyticsErrorMessage,
        now: () => now().getTime(),
      },
      { signedOut: kind?.leftOut.some(out => out.reason === 'signed-out') === true },
    );
    await reload().catch(() => undefined);
    if (said.kind === 'number') return {};
    return {
      said:
        said.kind === 'no-number' ? (
          <TogetherSaid link="Logins" words={said.words} {...(said.linked === false ? {} : { to: link })} />
        ) : (
          said.words
        ),
    };
  });
  // Each login's own bar, lowest first, under the block of its computer.
  const members = together.kinds.flatMap(kind => kind.members).sort((a, b) => a.left - b.left);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
      <QuotaTogether
        {...(checkLogin === undefined ? {} : { check })}
        kinds={together.kinds}
        note={together.note}
        signInTo={loginId => `${link}${signInsHash(machine.connection.daemonId, loginId)}`}
        {...(named ? { computer: machine.name } : {})}
      />
      {members.length === 0 ? null : (
        <>
          <TogetherRowsHeading />
          <ul className="m-0 grid min-w-0 list-none grid-cols-[minmax(0,1fr)] gap-3 p-0">
            {members.map(member => (
              <li className="min-w-0" key={member.id}>
                <LoginUsage
                  name={member.name}
                  tightest
                  wholeName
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
}
