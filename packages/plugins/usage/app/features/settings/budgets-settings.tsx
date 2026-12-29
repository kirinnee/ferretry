/**
 * SETTINGS › BUDGETS: every login on this machine with its spend budget — where it stands and a place to set it.
 *
 * The logins are Logins' (`GET /v1/logins`), the standing against each budget is Usage's own
 * (`GET /v1/usage/budgets`, which replaces the budget a credential list used to carry), and a save writes
 * `usage.yaml` through the checked configuration write (see `budget-editor.tsx`). A login that reads back no
 * standing yet shows the editor without a meter: unknown is never a zero.
 */

import { useReread, whenEvent } from '@ferretry/app';
import { Loading, WaitsForYourOk } from '@ferretry/app/ui';
import { waitingValueWords } from '@ferretry/kernel/contract';
import { LoginChanged, type LoginList, LoginListSchema } from '@ferretry/plugin-logins/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type BudgetsView, BudgetsViewSchema, loginLimits } from '../../../contract/index.ts';
import type { DaemonConnection, UsageClient } from '../../shell.ts';
import { readConfigFile } from '../../lib/config-files-client.ts';
import { newestReads } from '../../lib/newest-read.ts';
import { readMachineTimeZone, readPublicFeed } from '../../lib/usage-file.ts';
import { BudgetEditor, USAGE_FILE } from './budget-editor.tsx';

type BudgetsState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly logins: LoginList;
      readonly standing: BudgetsView;
      /** What waits in usage.yaml that is no login's limit (the zone, the public feed), one sentence each; none when nothing waits. */
      readonly waiting: readonly string[];
    };

const failureWords = (cause: unknown): string =>
  cause instanceof Error && cause.message.trim() !== '' ? cause.message : 'The daemon did not answer this request.';

export interface BudgetsSettingsProps {
  readonly connection: DaemonConnection;
  /** This daemon's client; the logins, their standing and the file are read through it. */
  readonly client: UsageClient;
  /** Supplied in tests; the zone this device reports, written to usage.yaml on a first save. */
  readonly deviceTimeZone?: string;
}

export function BudgetsSettings({ connection, client, deviceTimeZone }: BudgetsSettingsProps) {
  const [state, setState] = useState<BudgetsState>({ status: 'loading' });
  /** Only the NEWEST read counts, the first one included (a new machine starts it over a reload still running). */
  const reads = useRef(newestReads<BudgetsState>(next => next.status !== 'failed'));

  const read = useCallback(
    async (call: { readonly quiet?: true; readonly signal?: AbortSignal } = {}): Promise<BudgetsState> => {
      try {
        const [logins, standing] = await Promise.all([
          client.call('GET /v1/logins', call).then(answer => LoginListSchema.parse(answer)),
          client.call('GET /v1/usage/budgets', call).then(answer => BudgetsViewSchema.parse(answer)),
        ]);
        // What waits in the file is read to SAY so, from the start; a file that cannot be read says nothing (the editors say what they know).
        const file = await readConfigFile(client, 'usage.yaml', call).catch(() => undefined);
        const waiting: string[] = [];
        if (file?.state === 'pending') {
          const zone = readMachineTimeZone(file.text);
          if (typeof zone === 'string' && zone !== standing.timeZone)
            waiting.push(`Time zone — Waiting for you: ${zone}`);
          // A waiting REMOVAL of the zone: the text names none while one is in effect.
          if (zone === undefined && standing.timeZone !== undefined)
            waiting.push("Time zone — Waiting for you: none (this machine's own zone)");
          const feed = readPublicFeed(file.text);
          if (feed !== undefined && feed !== (standing.publicFeed === true))
            waiting.push(`Public usage feed — ${waitingValueWords(feed)}`);
        }
        return { status: 'ready', logins, standing, waiting };
      } catch (cause) {
        return { status: 'failed', message: failureWords(cause) };
      }
    },
    [client],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: a different daemon starts the read over
  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    void reads.current.run(
      read,
      next => {
        if (live) setState(next);
      },
      { restart: true },
    );
    return () => {
      live = false;
    };
  }, [connection.daemonId, read]);

  // A read made in the background that fails never empties the panel: the editors stay, with what was typed in them, until a read
  // succeeds. Only the first read may show "could not load". `false` answers: THIS read failed (what is shown is then the older read).
  const reload = useCallback(
    (): Promise<boolean> =>
      reads.current.run(read, next =>
        setState(previous => (next.status === 'failed' && previous.status === 'ready' ? previous : next)),
      ),
    [read],
  );

  // A login added, removed, renamed or signed out somewhere else is capped here at once. A login's `status` comes much more often and
  // changes nothing on this page, so it is left out. The editors keep what was typed in them: only the failed read is skipped.
  useReread(client, [whenEvent(LoginChanged, changed => changed.change !== 'status')], async call => {
    // A background read that fails changes nothing (the first read, still on its way, is not called failed because of it); the
    // answer of a computer the page has left is never drawn.
    await reads.current.run(
      () => read(call),
      next => setState(next),
      { background: true, signal: call.signal },
    );
  });

  return (
    <section
      className="fy-usage-settings flex min-w-0 flex-col gap-8"
      aria-label="Budgets"
      data-budgets-daemon={connection.daemonId}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="m-0 text-cell leading-base text-muted">
          A cap on what each login may spend here. Past its trigger nothing new starts on the login; past its hard limit
          its ferrets are stopped.
        </p>
      </div>
      {/* Every login's budget and the zone are in this one file, so what waits is said once, here. */}
      <WaitsForYourOk daemon={connection.daemonId} file={USAGE_FILE} onAnswered={() => void reload()} />
      {state.status === 'loading' ? <Loading kind="panel" label="Reading budgets…" /> : null}
      {state.status === 'failed' ? (
        <p role="alert" className="m-0 text-cell text-err" data-budgets-failed="">
          Budgets could not load: {state.message}
        </p>
      ) : null}
      {state.status === 'ready' && state.logins.logins.length === 0 ? (
        <p className="m-0 text-cell text-muted" data-budgets-empty="">
          No logins yet, so nothing to cap.
        </p>
      ) : null}
      {state.status === 'ready' && state.waiting.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-budgets-waiting="">
          {state.waiting.map(sentence => (
            <li key={sentence} className="text-cell leading-base text-warn">
              {sentence}
            </li>
          ))}
        </ul>
      ) : null}
      {state.status === 'ready' && state.logins.logins.length > 0 ? (
        <div className="grid min-w-0 grid-cols-1 gap-8">
          {state.logins.logins.map(login => (
            <div key={login.id} className="min-w-0" data-budgets-login={login.id}>
              <BudgetEditor
                label={login.label ?? login.email ?? login.id}
                credential={{
                  id: login.id,
                  // The METER (spend, level, reset times): display only.
                  budget: state.standing.budgets.find(entry => entry.login === login.id)?.budget ?? login.budget,
                }}
                // What is IN EFFECT (the kernel's version of usage.yaml) and the etag it was read with: what a save is built on.
                inEffect={{
                  limits: loginLimits(state.standing.limits, login.id),
                  timeZone: state.standing.timeZone,
                  etag: state.standing.etag,
                }}
                machineName={state.logins.machine}
                online
                client={client}
                onChanged={reload}
                {...(deviceTimeZone === undefined ? {} : { deviceTimeZone })}
              />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
