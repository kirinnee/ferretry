/**
 * AN ACCOUNT'S OWN PAGE, the half Runtimes draws (Logins' `logins.works-with` slot): "Used by" (the coding agents that use this account or
 * key, as the shared row) and "Use it with" (the agents that can start on it, each with Add that opens Add on this account).
 *
 * What is OFFERED is what can start: an agent the daemon says takes this account (`harnesses`) and that has a model to start on, from the
 * daemon's own answer (the models its runtime reports for this account, `nativeModels`); an agent with no models for this account is not
 * offered as if it went. No agent is named here: the names are the registry's, in the one tool order.
 */
import { daemonSettingsHref } from '@ferretry/app';
import { AgentHead, AgentRow } from '@ferretry/app/ui';
import { inToolOrder } from '@ferretry/plugin-logins/contract';
import type { ReactNode } from 'react';
import { isSupportedHarnessKey } from '../../contract/harness-words.ts';
import { type MachineView, modelWords, type RuntimeView } from '../../contract/index.ts';
import { calledOf } from '../features/fleet/runtimes/runtimes-model.ts';
import { currentDaemon, followInApp } from '../features/fleet/shell/machine-route.ts';

export interface AccountUsesProps {
  readonly machine: MachineView | null;
  /** `null`: the list could not be read, which is not the same as nobody using the account. */
  readonly runtimes: readonly RuntimeView[] | null;
  readonly loginId: string;
  /** The account as its page calls it. */
  readonly name: string;
  /** The harness keys the daemon says can use this account. */
  readonly harnesses: readonly string[];
  /** The line a maker's plan asks under an agent it does not list, by agent key (`planWarnings`). */
  readonly planLines?: Readonly<Record<string, string>> | undefined;
}

/** The model an agent would start with on this account, in words, or `undefined`. */
const startModel = (machine: MachineView | null, loginId: string, harness: string): string | undefined => {
  const first = machine?.nativeModels?.find(item => item.login === loginId && item.harness === harness)?.models[0];
  return first === undefined ? undefined : modelWords(first);
};

/** Whether this agent can start on the account: the daemon takes it, and it has a model (the two built-in agents carry their own catalog). */
export const offeredWith = (
  machine: MachineView | null,
  loginId: string,
  harnesses: readonly string[],
  harness: string,
): boolean =>
  harnesses.includes(harness) &&
  (isSupportedHarnessKey(harness) ||
    (machine?.nativeModels?.find(item => item.login === loginId && item.harness === harness)?.models.length ?? 0) > 0);

const addHref = (daemon: string, harness: string, loginId: string): string =>
  `${daemonSettingsHref(daemon, 'runtimes', 'runtimes')}#machines/${encodeURIComponent(daemon)}/runtimes/${encodeURIComponent(`add:${harness}:${loginId}`)}`;

const openHref = (daemon: string, runtime: string): string =>
  `${daemonSettingsHref(daemon, 'runtimes', 'runtimes')}#machines/${encodeURIComponent(daemon)}/runtimes/${encodeURIComponent(runtime)}`;

export function AccountUses({ machine, runtimes, loginId, name, harnesses, planLines }: AccountUsesProps): ReactNode {
  const daemon = currentDaemon();
  const tools = inToolOrder(machine?.tools ?? [], tool => tool.harness);
  const label = (harness: string): string => tools.find(tool => tool.harness === harness)?.label ?? harness;
  const used = (runtimes ?? []).filter(runtime => runtime.credential.id === loginId);
  const offered = tools.filter(tool => offeredWith(machine, loginId, harnesses, tool.harness));
  const left = tools.filter(tool => !offered.includes(tool));
  /** Why one agent is not offered: the daemon does not take this kind of login for it, or it has no model for this one. */
  const why = (harness: string): string =>
    harnesses.includes(harness) ? 'no model for it yet' : 'cannot use this kind of login';
  const button = 'kt-btn relative min-h-[44px] no-underline hover:no-underline';
  return (
    <div className="flex min-w-0 flex-col gap-4" data-login-uses="">
      <section className="flex min-w-0 flex-col gap-2" data-login-used-by="">
        <h4 className="m-0 text-meta font-semibold uppercase text-muted">Used by</h4>
        {runtimes === null ? (
          <p className="m-0 text-cell text-muted" data-login-used-by-unread="">
            Could not read which coding agents use this account. Try again in a moment.
          </p>
        ) : used.length === 0 ? (
          <p className="m-0 text-cell text-muted">No coding agent uses this account yet.</p>
        ) : (
          <div className="kt-panel flex min-w-0 flex-col overflow-hidden p-0">
            {used.map(runtime => (
              <AgentRow
                key={runtime.name}
                nested={false}
                cliName={runtime.name}
                called={calledOf(runtime)}
                agent={label(runtime.harness)}
                account={name}
                action={
                  daemon === null ? undefined : (
                    <a
                      className={button}
                      href={openHref(daemon, runtime.name)}
                      aria-label={`Open ${runtime.name}`}
                      onClick={followInApp}
                    >
                      Open
                    </a>
                  )
                }
              />
            ))}
          </div>
        )}
      </section>
      <section className="flex min-w-0 flex-col gap-2" data-login-use-it-with="">
        <h4 className="m-0 text-meta font-semibold uppercase text-muted">Use it with</h4>
        {offered.length === 0 ? (
          <p className="m-0 text-cell text-muted">No coding agent on this computer can start on this account.</p>
        ) : (
          <div className="kt-panel flex min-w-0 flex-col overflow-hidden p-0">
            {offered.map(tool => (
              <div key={tool.harness} className="flex min-w-0 flex-col" data-login-use-it-with-agent={tool.harness}>
                <AgentHead
                  agentKey={tool.harness}
                  letter={tool.label}
                  name={tool.label}
                  about={[startModel(machine, loginId, tool.harness), tool.installed ? undefined : 'Not installed']
                    .filter(part => part !== undefined)
                    .join(' · ')}
                  action={
                    daemon === null ? undefined : (
                      <a
                        className={button}
                        href={addHref(daemon, tool.harness, loginId)}
                        aria-label={`Add ${tool.label} with this account`}
                        onClick={followInApp}
                      >
                        Add
                      </a>
                    )
                  }
                />
                {planLines?.[tool.harness] === undefined ? null : (
                  <p className="m-0 px-panel pb-3 text-meta leading-base text-warn" data-plan-warning="">
                    {planLines[tool.harness]}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
        {left.length === 0 ? null : (
          <p className="m-0 text-cell text-muted" data-login-not-with="">
            Not with {left.map(tool => `${tool.label} (${why(tool.harness)})`).join(', ')}.
          </p>
        )}
      </section>
    </div>
  );
}
