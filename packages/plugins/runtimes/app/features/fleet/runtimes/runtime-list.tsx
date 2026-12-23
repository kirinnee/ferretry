/**
 * THE RUNTIMES SCREEN (Settings › Runtimes): one card per login, with what is left on it, and inside it the tools it runs ferrets in,
 * each with its model and its switch. A login, a tool and how its ferrets work are never mixed in one line, and no id is shown.
 * A thing that works carries no state word; one that needs something says what and has one button for it. The switched-off logins
 * are folded. Pressing a tool opens how its ferrets work; pressing the login's name opens the login.
 */

import { Fold, LoginUsage } from '@ferretry/app/ui';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import type { ReactNode } from 'react';
import { type MachineView, type RuntimeView, runtimeToolName } from '../../../../contract/index.ts';
import { loginLeft } from '../../../lib/login-left.ts';
import { Badge } from '../../../ui.ts';
import type { AccountChanges } from '../shell/apply-change-panel.tsx';
import { DisableSwitch } from '../shell/disable-switch.tsx';
import { currentDaemon, followInApp, tabHref } from '../shell/machine-route.ts';
import { skippedItems } from '../shell/skipped-model.ts';
import { isDefaultRuntime } from './default-runtime-model.ts';
import { InstallHarness, type InstallHarnessProps } from './install-harness.tsx';
import { type MachineData, machineDetailHash } from './machine-data.ts';
import { RuntimeActionsMenu } from './runtime-actions.tsx';
import { type LoginCard, type LoginTool, type MissingThing, loginCards } from './runtime-groups.ts';
import './runtime-list.css';
import { runtimeRowModel } from './runtimes-model.ts';
import { SkippedLine } from './skipped-line.tsx';

/** What the Install of a missing tool needs: the machine's client, and what to do once it is installed. */
export type InstallHere = Pick<InstallHarnessProps, 'client' | 'onInstalled'>;

/** A rename or a removal the person opened, by the runtime's name. */
export interface RuntimeAct {
  readonly kind: 'rename' | 'remove';
  readonly name: string;
}

export interface RuntimeListProps {
  readonly data: MachineData;
  readonly machine: MachineView | null;
  readonly machineName: string;
  readonly online: boolean;
  /** Usage's rows (empty while unread, or when Usage is off) and the time they are judged at. */
  readonly usage: readonly UsageAccountView[];
  /** Usage has answered, or will not: until then a row says nothing of what is left, never "no usage data". */
  readonly usageSettled: boolean;
  readonly now: number;
  /** Why this browser may not rename or remove one, or `null`. */
  readonly refusal: string | null;
  readonly onAct: (act: RuntimeAct) => void;
  /** Offered on a runtime that is not the default; absent while the machine has not answered. */
  readonly onMakeDefault?: (name: string) => void;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
  readonly install: InstallHere;
  /** Opens the form that sets another tool up on this login. */
  readonly onAddWay: (login: string) => void;
}

const BUTTON = 'kt-btn relative min-h-[44px] no-underline hover:no-underline';

/** The one button that helps. */
function Help({
  runtime,
  missing,
  list,
}: {
  runtime: RuntimeView;
  missing: MissingThing;
  list: RuntimeListProps;
}): ReactNode {
  if (missing.help === 'install')
    return (
      <InstallHarness
        {...list.install}
        harness={runtime.harness}
        label={runtimeToolName(runtime)}
        className="min-h-[44px]"
      />
    );
  const signIn = missing.help === 'sign-in';
  return (
    <a
      className={BUTTON}
      href={
        signIn
          ? tabHref(currentDaemon(), list.machineName, 'sign-ins', runtime.credential.id)
          : machineDetailHash(list.machineName, 'runtimes', runtime.name)
      }
      {...(signIn ? { onClick: followInApp } : {})}
      data-runtime-help={missing.help}
    >
      {signIn ? 'Sign in' : 'See why'}
    </a>
  );
}

/** One tool under its login: its name, its model, and either its switch or the one button that helps. */
function ToolRow({ card, tool, list }: { card: LoginCard; tool: LoginTool; list: RuntimeListProps }): ReactNode {
  const { machine, machineName } = list;
  const { runtime, missing, title } = tool;
  const isDefault = isDefaultRuntime(machine, runtime);
  const off = runtime.disabled !== undefined;
  // A signed-out login says so once, on the card.
  const said = card.signedOut && missing?.help === 'sign-in' ? null : missing;
  return (
    <li className="fy-tool-row" data-runtime-card={runtime.name}>
      <DisableSwitch
        compact
        className="fy-tool-row__more empty:hidden"
        target={{ kind: 'runtime', name: runtime.name }}
        disabled={runtime.disabled}
        login={{
          id: runtime.credential.id,
          href: tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id),
        }}
        machineName={machineName}
        online={list.online}
        changes={list.changes}
        onChanged={list.reload}
      >
        {({ toggle, details }) => (
          <>
            <a
              className="absolute inset-0"
              data-runtime-row={runtime.name}
              href={machineDetailHash(machineName, 'runtimes', runtime.name)}
            >
              <span className="sr-only">{`${card.name} in ${title}: how its ferrets work`}</span>
            </a>
            <div className="fy-tool-row__what">
              <span className="fy-tool-row__name">
                {`Runs in ${title}`}
                {isDefault ? (
                  <Badge tone="ok" className="shrink-0" data-runtime-default-badge="">
                    Default
                  </Badge>
                ) : null}
              </span>
              <span className="fy-tool-row__detail">
                {/* A tool that cannot start says why, and nothing else: which model it would use does not matter yet. */}
                {said === null ? (
                  <span data-runtime-details="">{runtimeRowModel(runtime)}</span>
                ) : (
                  <span className="text-warn" data-runtime-reason="">
                    {said.sentence}
                  </span>
                )}
              </span>
            </div>
            <div className="fy-tool-row__act">
              {missing === null ? toggle : said === null ? null : <Help runtime={runtime} missing={said} list={list} />}
              <RuntimeActionsMenu
                runtime={runtime}
                refusal={list.refusal}
                onRename={() => list.onAct({ kind: 'rename', name: runtime.name })}
                onRemove={() => list.onAct({ kind: 'remove', name: runtime.name })}
                {...(list.onMakeDefault === undefined || off || isDefault
                  ? {}
                  : { onMakeDefault: () => list.onMakeDefault?.(runtime.name) })}
              />
            </div>
            {details}
          </>
        )}
      </DisableSwitch>
      <SkippedLine name={runtime.name} items={skippedItems(runtime)} className="fy-tool-row__more" />
    </li>
  );
}

/** One login: what is left on it, then the tools it runs ferrets in. */
function LoginSection({ card, list }: { card: LoginCard; list: RuntimeListProps }): ReactNode {
  const login = tabHref(currentDaemon(), list.machineName, 'sign-ins', card.id);
  const working = card.tools.some(tool => tool.runtime.disabled === undefined);
  const left =
    card.signedOut || !working || !list.usageSettled
      ? {}
      : loginLeft(list.usage.find(row => row.agent === card.id) ?? null, list.now);
  return (
    <li className="kt-panel fy-login-card" data-login-card={card.id}>
      <div className="fy-login-card__head">
        <a className="absolute inset-0" data-login-link="" href={login} onClick={followInApp}>
          <span className="sr-only">{`The login ${card.name}`}</span>
        </a>
        <LoginUsage
          name={card.name}
          {...left}
          {...(card.signedOut
            ? { detail: <span className="text-warn">Signed out. No ferret can start on it.</span> }
            : card.who === undefined
              ? {}
              : { detail: card.who })}
        />
        {card.signedOut ? (
          <a className={BUTTON} href={login} onClick={followInApp} data-runtime-help="sign-in">
            Sign in
          </a>
        ) : null}
      </div>
      <ul className="fy-login-card__tools">
        {card.tools.map(tool => (
          <ToolRow key={tool.runtime.name} card={card} tool={tool} list={list} />
        ))}
      </ul>
      {card.more ? (
        <div className="fy-login-card__foot">
          {card.chosenForYou ? (
            <span data-login-chosen-for-you="">
              Ferretry picked {card.tools.map(tool => tool.title).join(' and ')}.
            </span>
          ) : null}
          <button
            type="button"
            className="fy-login-card__add"
            data-add-way={card.id}
            onClick={() => list.onAddWay(card.id)}
          >
            {card.chosenForYou ? 'Change' : 'Add another way'}
          </button>
        </div>
      ) : null}
    </li>
  );
}

function Cards({ cards, list }: { cards: readonly LoginCard[]; list: RuntimeListProps }): ReactNode {
  return (
    <ul className="fy-login-cards">
      {cards.map(card => (
        <LoginSection key={card.id} card={card} list={list} />
      ))}
    </ul>
  );
}

export function RuntimeList(props: RuntimeListProps) {
  const { ready, needs, off } = loginCards(props.data.runtimes.runtimes, props.data.credentials.logins, props.machine);
  return (
    <div className="fy-runtime-list">
      {ready.length === 0 ? null : (
        <section aria-label="Ready to use" data-runtimes-group="ready">
          <Cards cards={ready} list={props} />
        </section>
      )}
      {needs.length === 0 ? null : (
        <section aria-labelledby="runtimes-needs" data-runtimes-group="needs">
          <h3 className="m-0 mb-2 text-base font-semibold text-fg" id="runtimes-needs">
            Needs something ({needs.length})
          </h3>
          <Cards cards={needs} list={props} />
        </section>
      )}
      {off.length === 0 ? null : (
        <Fold id="runtimes-off" level={3} title={`Switched off (${String(off.length)})`}>
          <Cards cards={off} list={props} />
        </Fold>
      )}
    </div>
  );
}
