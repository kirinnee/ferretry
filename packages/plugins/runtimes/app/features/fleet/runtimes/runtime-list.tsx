/**
 * THE RUNTIMES SCREEN: one flat list. A row is the runtime's NAME, a badge with its ONE harness, one small line (its login, its model),
 * what is left as one number, its switch and More. The name is changed where it stands. A thing that works carries no state word; one
 * that needs something says what and has one button for it. Every other fact is on the runtime's own page: a word stands on the row
 * only when a person decides something with it.
 */

import { LoginUsage } from '@ferretry/app/ui';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { type RuntimeView, runtimeToolName } from '../../../../contract/index.ts';
import { tightestLeft } from '../../../lib/login-left.ts';
import type { RuntimeWords } from '../../../lib/runtime-words.ts';
import { Badge } from '../../../ui.ts';
import type { AccountChanges } from '../shell/apply-change-panel.tsx';
import { DisableSwitch } from '../shell/disable-switch.tsx';
import { currentDaemon, followInApp, tabHref } from '../shell/machine-route.ts';
import { InstallHarness, type InstallHarnessProps } from './install-harness.tsx';
import { machineDetailHash } from './machine-data.ts';
import { RenameInPlace } from './rename-in-place.tsx';
import { RuntimeActionsMenu } from './runtime-actions.tsx';
import type { MissingThing, RuntimeRow } from './runtime-rows.ts';
import '../../../components/runtime-words.css';
import './runtime-list.css';
import { runtimeModelWords } from './runtimes-model.ts';

/** What the Install of a missing tool needs: the machine's client, and what to do once it is installed. */
export type InstallHere = Pick<InstallHarnessProps, 'client' | 'onInstalled'>;

/** A rename or a removal the person opened, by the runtime's stored name. */
export interface RuntimeAct {
  readonly kind: 'rename' | 'remove';
  readonly name: string;
}

export interface RuntimeListProps {
  readonly rows: readonly RuntimeRow[];
  readonly words: ReadonlyMap<string, RuntimeWords>;
  readonly machineName: string;
  readonly online: boolean;
  /** Usage's rows (empty while unread, or when Usage is off) and the time they are judged at. */
  readonly usage: readonly UsageAccountView[];
  readonly now: number;
  /** Why this browser may not rename or remove one, or `null`. */
  readonly refusal: string | null;
  /** The runtime whose name is being typed. */
  readonly renaming: string | null;
  readonly onAct: (act: RuntimeAct | null) => void;
  /** Offered on a runtime that is not the default; absent while the machine has not answered. */
  readonly onMakeDefault?: (name: string) => void;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
  readonly install: InstallHere;
}

const BUTTON = 'kt-btn relative min-h-[44px] no-underline hover:no-underline';

const HELP_WORDS = { 'sign-in': 'Sign in', key: 'Add key', 'new-key': 'Change key', look: 'See why' } as const;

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
  // All three are put right on the login's own page.
  const atLogin = missing.help !== 'look';
  return (
    <a
      className={BUTTON}
      href={
        atLogin
          ? tabHref(currentDaemon(), list.machineName, 'sign-ins', runtime.credential.id)
          : machineDetailHash(list.machineName, 'runtimes', runtime.name)
      }
      {...(atLogin ? { onClick: followInApp } : {})}
      data-runtime-help={missing.help}
    >
      {HELP_WORDS[missing.help]}
    </a>
  );
}

/** "GLM / Z.ai, GLM-5.3": the login is left out when the runtime is called the same, the model when nobody set one. */
function LoginAndModel({ row }: { row: RuntimeRow }): ReactNode {
  const { words, runtime, missing } = row;
  const said = [words.login === words.name ? undefined : words.login, runtimeModelWords(runtime)].filter(
    part => part !== undefined,
  );
  return (
    <>
      {said.length === 0 ? null : (
        <span className="block" data-runtime-details="">
          {said.join(', ')}
        </span>
      )}
      {missing === null ? null : (
        <span className="block text-warn" data-runtime-reason="">
          {missing.sentence}
        </span>
      )}
    </>
  );
}

function Row({ row, list }: { row: RuntimeRow; list: RuntimeListProps }): ReactNode {
  const { machineName } = list;
  const { runtime, words, missing, isDefault } = row;
  const off = runtime.disabled !== undefined;
  const renaming = list.renaming === runtime.name;
  const rename = (): void => list.onAct({ kind: 'rename', name: runtime.name });
  const left =
    off || missing !== null
      ? {}
      : tightestLeft(list.usage.find(each => each.agent === runtime.credential.id) ?? null, list.now);
  return (
    <li className="fy-runtime-row fy-runtime-facts" data-runtime-card={runtime.name}>
      <DisableSwitch
        compact
        shown={words.name}
        className="fy-runtime-row__more empty:hidden"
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
            {renaming ? (
              <RenameInPlace
                stored={runtime.name}
                words={list.words}
                changes={list.changes}
                onClose={() => list.onAct(null)}
                onRenamed={() => {
                  list.onAct(null);
                  void list.reload();
                }}
              />
            ) : (
              <>
                <a
                  className="absolute inset-0"
                  data-runtime-row={runtime.name}
                  href={machineDetailHash(machineName, 'runtimes', runtime.name)}
                >
                  <span className="sr-only">{`${words.name}, ${words.harness}`}</span>
                </a>
                <LoginUsage
                  name={words.name}
                  state={
                    <span className="fy-runtime-row__badges">
                      <button
                        type="button"
                        className="fy-runtime-row__rename"
                        aria-label={`Rename ${words.name}`}
                        title={list.refusal ?? 'Rename'}
                        disabled={list.refusal !== null}
                        data-runtime-rename={runtime.name}
                        onClick={rename}
                      >
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <Badge className="fy-runtime-badge" data-runtime-harness="">
                        {words.harness}
                      </Badge>
                      {isDefault ? (
                        <Badge tone="ok" className="fy-runtime-badge" data-runtime-default-badge="">
                          Default
                        </Badge>
                      ) : null}
                    </span>
                  }
                  detail={<LoginAndModel row={row} />}
                  {...left}
                />
              </>
            )}
            <div className="fy-runtime-row__act">
              {missing === null ? toggle : <Help runtime={runtime} missing={missing} list={list} />}
              <RuntimeActionsMenu
                name={runtime.name}
                shown={words.name}
                refusal={list.refusal}
                onRename={rename}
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
    </li>
  );
}

export function RuntimeList(props: RuntimeListProps) {
  return (
    <ul className="kt-panel fy-runtime-list" aria-label="Runtimes">
      {props.rows.map(row => (
        <Row key={row.runtime.name} row={row} list={props} />
      ))}
    </ul>
  );
}
