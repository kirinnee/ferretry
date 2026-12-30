/**
 * The Runtimes tab (docs/design/account-model.md §4.2): what you launch on this machine — each a login
 * plus a profile — and each runtime's own page: its login, its profile's layers newest on top, its
 * model set, the fixed layer Ferretry adds last for an agent runtime, and Launch.
 *
 * Today's "Import conversations…" button is a link to Conversation's `links` screen (V-0285): the verb is now
 * Conversation's `fy link`, so the screen that lists, previews and keeps conversations is Conversation's to draw.
 *
 * Launch never starts anything by itself. It opens the ordinary New session form with this runtime
 * picked, so the person still chooses the folder and says what they want; it is a click, never a load.
 */

import { type RuntimeWords, nameIn, runtimeWords } from '../../../../contract/index.ts';
import type { UsageAccountView } from '@ferretry/plugin-usage/contract';
import { Fold, Loading, LoginUsage } from '@ferretry/app/ui';
import {
  type MachineView,
  type RuntimeView,
  profileDisplayName,
  terminalSignInWords,
} from '../../../../contract/index.ts';
import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { isResting, RESTING_LABEL, RESTING_WORDS } from '@ferretry/plugin-logins/contract';
import { useMemo, useState } from 'react';
import { useUsageRows } from '../../../hooks/use-usage-rows.ts';
import { Badge, Button, cn, useNow } from '../../../ui.ts';
import { madeByFerretry } from '../../../lib/chosen-runtimes.ts';
import { harnessAbout } from '../../../lib/harness-about.ts';
import { loginLeft } from '../../../lib/login-left.ts';
import { conversationsHref } from '../../../lib/conversations-link.ts';
import { type MoveFerret, moveFerretWith } from '../../../lib/move-ferret.ts';
import { AccountStatus } from '../shell/account-status.tsx';
import { type AccountChanges, useAccountChanges } from '../shell/apply-change-panel.tsx';
import { DisableSwitch } from '../shell/disable-switch.tsx';
import { currentDaemon, followInApp, tabHref } from '../shell/machine-route.ts';
import type { MachineTabProps } from '../shell/machine-tab.ts';
import { skippedItems } from '../shell/skipped-model.ts';
import { AddRuntime } from './add-runtime.tsx';
import { DefaultRuntimeControl } from './default-runtime.tsx';
import { isDefaultRuntime } from './default-runtime-model.ts';
import { HowItWorks } from './how-it-works.tsx';
import { InstallHarness } from './install-harness.tsx';
import { addRuntimeOf, type MachineData, useMachineData, useMachineDetail } from './machine-data.ts';
import { RenameInPlace } from './rename-in-place.tsx';
import { RemoveRuntimeDialog, RuntimeActionButtons } from './runtime-actions.tsx';
import { runtimeActionRefusal } from './runtime-actions-model.ts';
import { AgentsList } from './agents-list.tsx';
import { launchHref } from './launch-href.ts';
import type { InstallHere, RuntimeAct } from './runtime-acts.ts';
import { runtimeRows } from './runtime-rows.ts';
import {
  harnessInstalled,
  launchLabel,
  layerRows,
  offeredAgents,
  modelRows,
  modelSetNote,
  runtimeProfileLine,
} from './runtimes-model.ts';
import '../../../components/runtime-words.css';
import { LoginFileNotices } from './login-file-notices.tsx';
import { RepliesSection } from './replies-section.tsx';
import { BesideLine } from './beside-line.tsx';
import { SkippedLine } from './skipped-line.tsx';
import { harnessName } from '../../../../contract/harness-words.ts';
import { keyRefused, planWarning } from '@ferretry/plugin-logins/contract';

/** The status shape a runtime shows: its login's. */
const runtimeWord = (runtime: RuntimeView) => runtime.credential.status ?? 'checking';

/** Whose account the login is, as far as the machine knows. */
const loginLine = (runtime: RuntimeView, data: MachineData): string | undefined => {
  const { email } = data.credentials.logins.find(item => item.id === runtime.credential.id) ?? {};
  const { label } = runtime.credential;
  return email === undefined || label === undefined ? (email ?? label) : `${email} (${label})`;
};

export { launchHref } from './launch-href.ts';

function Section({ title, children }: { readonly title: React.ReactNode; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h4 className="m-0 flex items-center gap-1 text-meta font-semibold uppercase text-muted">{title}</h4>
      {children}
    </section>
  );
}

interface RuntimePageProps {
  readonly runtime: RuntimeView;
  readonly data: MachineData;
  readonly machine: MachineView | null;
  readonly machineName: string;
  readonly online: boolean;
  readonly onBack: () => void;
  /** Why this browser may not rename or remove it, or `null`. */
  readonly refusal: string | null;
  readonly onAct: (act: RuntimeAct | null) => void;
  readonly renaming: boolean;
  readonly words: ReadonlyMap<string, RuntimeWords>;
  readonly usage: readonly UsageAccountView[];
  readonly now: number;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
  readonly install: InstallHere;
  /** Offered while this is not the machine's default and it can be: the pick goes to the one apply panel on the list. */
  readonly onMakeDefault?: () => void;
}

/** The switch on a runtime: its own, or its login's when that is what holds it off. */
function RuntimeSwitch({
  runtime,
  shown,
  machineName,
  online,
  changes,
  reload,
}: {
  readonly runtime: RuntimeView;
  readonly shown: string;
  readonly machineName: string;
  readonly online: boolean;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
}) {
  return (
    <DisableSwitch
      shown={shown}
      target={{ kind: 'runtime', name: runtime.name }}
      disabled={runtime.disabled}
      login={{
        id: runtime.credential.id,
        href: tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id),
      }}
      machineName={machineName}
      online={online}
      changes={changes}
      onChanged={reload}
    />
  );
}

function RuntimePage({
  runtime,
  data,
  machine,
  machineName,
  online,
  onBack,
  refusal,
  onAct,
  renaming,
  words,
  usage,
  now,
  changes,
  reload,
  install,
  onMakeDefault,
}: RuntimePageProps) {
  const installed = harnessInstalled(machine, runtime.harness);
  const word = runtimeWord(runtime);
  // Claude's only "refresh due" is an access token run out with its renewal token held: Claude Code renews it on next use.
  const resting = isResting({
    harness: runtime.harness,
    status: { word, reason: 'access_expired_refreshable' },
  });
  /** A login that is a key: there is nothing to sign in to. */
  const isKey = runtime.credential.store === 'environment';
  const login = data.credentials.logins.find(item => item.id === runtime.credential.id);
  const refused = login !== undefined && keyRefused(login);
  // The maker's plan does not list this agent: one plain line under the account (plan-rules.ts owns the rule).
  const planLine = login === undefined ? undefined : planWarning(login, runtime.harness);
  const profile = data.profiles.profiles.find(item => item.name === runtime.profile);
  const layers = profile === undefined ? [] : layerRows(profile, data.components, runtime.harness);
  const models = modelRows(runtime);
  const canLaunch = online && runtime.launch.available;
  const signInWords = terminalSignInWords(runtime.credential.store, word);
  const said = words.get(runtime.name);
  const shown = nameIn(words, runtime.name);
  const account = loginLine(runtime, data);
  const made = madeByFerretry(data.credentials.logins).has(runtime.name);
  const left = loginLeft(usage.find(each => each.agent === runtime.credential.id) ?? null, now);
  return (
    <section className="flex min-w-0 flex-col gap-4" data-runtime-page={runtime.name}>
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="kt-btn--flush-start"
          data-page-back=""
          onClick={onBack}
        >
          <ChevronLeft size={16} aria-hidden="true" />
          Runtimes
        </Button>
        {renaming ? (
          <div className="mt-2">
            <RenameInPlace
              stored={runtime.name}
              words={words}
              changes={changes}
              onClose={() => onAct(null)}
              onRenamed={() => {
                onAct(null);
                void reload();
              }}
            />
          </div>
        ) : (
          <h3
            className="m-0 mt-2 flex flex-wrap items-center gap-2 break-words text-title font-semibold text-fg"
            data-runtime-title=""
          >
            {shown}
            <Badge className="fy-runtime-badge" data-runtime-harness="">
              {said?.harness}
            </Badge>
          </h3>
        )}
        {harnessAbout(runtime.harness) === undefined ? null : (
          <p className="m-0 mt-2 text-ui text-muted" data-runtime-harness-about="">
            {harnessAbout(runtime.harness)}
          </p>
        )}
        <div className="mt-3 flex flex-col gap-1">
          <RuntimeActionButtons
            name={runtime.name}
            shown={shown}
            refusal={refusal}
            onRename={() => onAct({ kind: 'rename', name: runtime.name })}
            onRemove={() => onAct({ kind: 'remove', name: runtime.name })}
          />
          {refusal === null ? null : (
            <p className="m-0 text-meta leading-base text-warn" data-runtime-actions-refused="">
              {refusal}
            </p>
          )}
          {isDefaultRuntime(machine, runtime) ? (
            <p className="m-0 text-ui text-muted" data-runtime-default-badge="">
              New ferrets start on this one unless you choose another.
            </p>
          ) : onMakeDefault === undefined || runtime.disabled !== undefined ? null : (
            <div>
              <Button
                type="button"
                variant="secondary"
                className="min-h-[44px]"
                data-runtime-make-default=""
                onClick={onMakeDefault}
              >
                Make default
              </Button>
            </div>
          )}
          {made ? (
            <p className="m-0 text-ui text-muted" data-runtime-made="">
              Ferretry made this one, because the login had no runtime. It leaves when you add your own on this login.
              Rename it to keep it.
            </p>
          ) : null}
        </div>
      </div>

      <RuntimeSwitch
        runtime={runtime}
        shown={shown}
        machineName={machineName}
        online={online}
        changes={changes}
        reload={reload}
      />

      <SkippedLine name={runtime.name} items={skippedItems(runtime)} />
      <BesideLine runtime={runtime} />

      {installed ? null : (
        <div data-runtime-note="missing">
          <InstallHarness {...install} harness={runtime.harness} label={harnessName(runtime.harness)} />
        </div>
      )}
      {word === 'needs_sign_in' ? (
        <div role="status" className="kt-panel flex flex-col gap-1 p-panel" data-runtime-note="sign-in">
          <p className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
            <AccountStatus word="needs_sign_in" {...(isKey ? { label: 'Needs a key' } : {})} />{' '}
            {isKey ? 'This login needs a key' : 'This login needs sign-in'}
          </p>
          <p className="m-0 text-cell text-muted">
            {isKey ? 'Add it' : 'Sign in'} once and every runtime that uses it can launch.
          </p>
          <a
            href={tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id)}
            onClick={followInApp}
            className="inline-flex min-h-[var(--target-floor)] w-fit items-center text-cell font-semibold text-accent underline"
            data-runtime-sign-in=""
          >
            {isKey ? 'Add key' : 'Sign in'}
          </a>
        </div>
      ) : null}
      {refused ? (
        <div role="status" className="kt-panel flex flex-col gap-1 p-panel" data-runtime-note="key-refused">
          <p className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
            <AccountStatus word="needs_sign_in" label="Key refused" /> Key refused
          </p>
          <p className="m-0 text-cell text-muted">The provider refused this login’s key.</p>
          <a
            href={tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id)}
            onClick={followInApp}
            className="inline-flex min-h-[var(--target-floor)] w-fit items-center text-cell font-semibold text-accent underline"
            data-runtime-change-key=""
          >
            Change key
          </a>
        </div>
      ) : null}
      {resting ? (
        <div role="status" className="kt-panel flex flex-col gap-1 p-panel" data-runtime-note="resting">
          <p className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
            <AccountStatus word="ready" label={RESTING_LABEL} /> {RESTING_LABEL}
          </p>
          <p className="m-0 text-cell text-muted">{RESTING_WORDS} Nothing to do.</p>
        </div>
      ) : word === 'refresh_due' ? (
        <div role="status" className="kt-panel flex flex-col gap-1 p-panel" data-runtime-note="refresh">
          <p className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
            <AccountStatus word="refresh_due" /> Refresh due
          </p>
          <p className="m-0 text-cell text-muted">Ferretry renews the sign-in when you launch. Nothing to do.</p>
        </div>
      ) : null}

      <HowItWorks runtime={runtime} profile={profile} machineName={machineName} />

      <Section title="Login">
        <a
          href={tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id)}
          onClick={followInApp}
          className="kt-panel flex min-h-control min-w-0 items-center gap-3 p-panel no-underline hover:border-accent hover:no-underline"
          data-runtime-credential={runtime.credential.id}
        >
          {refused ? (
            <AccountStatus word="needs_sign_in" label="Key refused" />
          ) : (
            <AccountStatus
              word={resting ? 'ready' : word}
              {...(signInWords === undefined ? (resting ? { label: RESTING_LABEL } : {}) : { label: signInWords })}
            />
          )}
          <span className="block min-w-0 flex-1">
            <LoginUsage
              name={said?.login ?? runtime.credential.id}
              {...(account === undefined ? {} : { detail: account })}
              {...left}
            />
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
        </a>
        {planLine === undefined ? null : (
          <p className="m-0 mt-2 text-ui leading-base text-warn" data-plan-warning="">
            {planLine}
          </p>
        )}
      </Section>

      <Fold id="runtime-parts" level={3} title="Details">
        <div className="flex min-w-0 flex-col gap-4 pt-2">
          <p className="m-0 text-meta text-muted" data-runtime-stored-name="">
            Command name: <span className="font-mono break-all">{runtime.name}</span>
          </p>
          <Section title={`Parts of ${profileDisplayName(runtime.profile)}`}>
            <p className="m-0 text-meta text-muted">{runtimeProfileLine(runtime, profile)}</p>
            {layers.length === 0 ? null : (
              <div className="flex flex-col gap-1" data-runtime-layers="">
                <p className="m-0 text-meta text-muted">Newest on top · newer layer wins</p>
                <ol className="m-0 flex list-none flex-col gap-1 p-0">
                  {layers.map((layer, index) => (
                    <li
                      key={layer.reference}
                      className={cn(
                        'kt-panel flex min-w-0 items-start gap-3 px-panel py-row-y',
                        layer.skipped && 'opacity-60',
                      )}
                      data-runtime-layer={layer.reference}
                    >
                      <span className="w-5 shrink-0 text-meta text-muted">{layers.length - index}</span>
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="break-words text-cell font-semibold text-fg">{layer.title}</span>
                        {layer.notes.length === 0 && !layer.skipped ? null : (
                          <span className="flex flex-wrap gap-1">
                            {layer.skipped ? <Badge>Skipped on {harnessName(runtime.harness)}</Badge> : null}
                            {layer.notes.map(note => (
                              <Badge
                                key={note}
                                tone={note.startsWith('Partly') || note.includes('not found') ? 'warn' : 'pend'}
                                className="max-w-full !whitespace-normal"
                              >
                                {note}
                              </Badge>
                            ))}
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </Section>

          <Section title="Models">
            {models.length === 0 ? null : (
              <ul className="kt-panel m-0 flex list-none flex-col gap-1 p-panel" data-runtime-models="">
                {models.map(model => (
                  <li key={model.id} className="flex min-w-0 items-center justify-between gap-2 text-cell">
                    {model.available ? (
                      <span className="min-w-0 truncate text-fg">{model.name}</span>
                    ) : (
                      <s className="min-w-0 truncate text-muted">{model.name}</s>
                    )}
                    <span className={model.available ? 'text-muted' : 'text-err'}>
                      {model.available ? (model.isDefault ? 'Default' : '') : 'Not available on this login'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="m-0 text-cell leading-base text-muted" data-runtime-model-note="">
              {modelSetNote(runtime)}
            </p>
          </Section>
          {runtime.fixedLayer === undefined ? null : (
            <Section
              title={
                <>
                  <Lock size={12} aria-hidden="true" /> Fixed layer
                </>
              }
            >
              <div data-runtime-fixed-layer="" className="flex flex-col gap-2">
                <p className="m-0 text-cell leading-base text-fg">
                  When Ferretry launches {shown} it adds a locked layer last. You can’t edit it here.
                </p>
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                  {runtime.fixedLayer.entries.map(entry => (
                    <li
                      key={entry.key}
                      className="kt-panel flex min-w-0 items-center gap-2 px-panel py-row-y text-cell"
                    >
                      <Lock size={14} aria-hidden="true" className="shrink-0 text-muted" />
                      <span className="min-w-0 break-all font-mono text-fg">
                        {entry.key} = {entry.value}
                      </span>
                    </li>
                  ))}
                </ul>
                {runtime.fixedLayer.overridden.length === 0 ? null : (
                  <ul className="m-0 flex list-none flex-col gap-1 p-0" data-runtime-overridden="">
                    {runtime.fixedLayer.overridden.map((entry, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: withheld rows share one text, so only the position tells them apart; the list is read-only
                      <li key={`${entry.from}:${index}`} className="flex min-w-0 flex-col px-3 py-1 text-cell">
                        <s className="break-all font-mono text-muted">
                          {entry.key} = {entry.value}
                        </s>
                        <span className="text-muted">{entry.sentence}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Section>
          )}
        </div>
      </Fold>

      {runtime.channel === undefined ? null : (
        <Section title="Replies">
          <RepliesSection runtime={runtime} online={online} changes={changes} reload={reload} />
        </Section>
      )}

      <div className="border-t border-border pt-3">
        {canLaunch ? (
          <a
            href={launchHref(currentDaemon(), runtime.wrapper)}
            onClick={event => followInApp(event)}
            className="kt-btn w-full justify-center no-underline hover:no-underline"
            data-variant="primary"
            data-runtime-launch=""
          >
            {launchLabel(runtime, machineName, online, shown)}
          </a>
        ) : (
          <Button type="button" variant="primary" className="w-full" disabled data-runtime-launch="">
            {launchLabel(runtime, machineName, online, shown)}
          </Button>
        )}
      </div>
    </section>
  );
}

/** The default is marked on its own row and changed from a row's menu: its box is drawn only while a change waits, or something is wrong. */
const asksDefault = (machine: MachineView, picked: string | null): boolean =>
  picked !== null || machine.defaultRuntime === null || (machine.notices ?? []).length > 0;

/** The default's box is mounted by the pick itself, and the row that was pressed may be far below it. */
const bringIntoView = (node: HTMLElement | null): void => node?.scrollIntoView?.({ block: 'nearest' });

export interface RuntimesTabOptions {
  /**
   * Moves one ferret onto another runtime, restarting it there with its conversation. Absent, it is Ferrets' declared
   * move route over `client` (R-0355); a test supplies its own.
   */
  readonly moveFerret?: MoveFerret;
}

export function RuntimesTab({
  client,
  machineName,
  machine,
  online,
  moveFerret: suppliedMove,
  onRetry,
  onRefresh,
}: MachineTabProps & RuntimesTabOptions) {
  const moveFerret = useMemo(() => suppliedMove ?? moveFerretWith(client), [suppliedMove, client]);
  const { state, data, reload } = useMachineData(client);
  const changes = useAccountChanges({ client });
  const usage = useUsageRows(client);
  const now = useNow();
  // The Install of a missing tool: afterwards the machine and the runtimes are read again, so the "isn’t installed" notes go.
  const install: InstallHere = {
    client,
    onInstalled: () => {
      (onRefresh ?? onRetry)();
      void reload();
    },
  };
  const [detail, openDetail] = useMachineDetail(machineName, 'runtimes');
  const [adding, setAdding] = useState(false);
  // A link to `add:<login or tool>` opens the add form on it (Add a login leads here for a tool with no login of its own).
  const addFor = addRuntimeOf(detail);
  const [act, setAct] = useState<RuntimeAct | null>(null);
  const [pickedDefault, setPickedDefault] = useState<string | null>(null);
  const refusal = runtimeActionRefusal(changes.authority);

  const start = (): void => {
    changes.clear();
    setAdding(true);
  };

  // M3: a machine that is not set up has no runtimes. Bringing in the host's setup is one way to get the first; adding
  // one by hand is the other, and it stays reachable because a machine with no host login to import has no other way.
  if (machine !== null && !machine.setUp && !adding && addFor === undefined)
    return (
      <div className="kt-panel flex flex-col items-start gap-2 p-panel" data-runtimes-not-set-up="">
        <h3 className="m-0 text-row font-semibold text-fg">No runtimes on {machineName} yet</h3>
        <p className="m-0 text-cell leading-base text-muted">
          Finish setting it up above to bring in your Claude Code and Codex setup. Every account that is ready gets a
          coding agent by itself.
        </p>
        <Button type="button" variant="primary" data-add-runtime="" onClick={start}>
          Add runtime
        </Button>
      </div>
    );

  if (data === null)
    return state.kind === 'failed' ? (
      <p role="alert" className="m-0 text-cell leading-base text-warn" data-runtimes-failed="">
        {state.sentence}
      </p>
    ) : (
      <Loading kind="page" label={`Reading the runtimes on ${machineName}…`} />
    );

  if (adding || addFor !== undefined)
    return (
      <AddRuntime
        // A link to another login while the form is open starts the form over on that one.
        key={addFor ?? ''}
        data={data}
        reload={reload}
        changes={changes}
        machine={machine}
        machineName={machineName}
        online={online}
        {...(addFor === undefined ? {} : { on: addFor })}
        onFinish={() => {
          setAdding(false);
          openDetail(null);
        }}
      />
    );

  const runtimes = data.runtimes.runtimes;
  const rows = runtimeRows(runtimes, data.credentials.logins, machine);
  const offered = rows.map(row => row.runtime);
  // A page opened on one nobody chose (a link, a profile) still has its words; otherwise such a one holds no name against the others.
  const words = new Map([
    ...[...runtimeWords(runtimes, data.credentials.logins)].filter(([stored]) => stored === detail),
    ...rows.map(row => [row.runtime.name, row.words] as const),
  ]);
  const open = (next: RuntimeAct | null): void => {
    changes.clear();
    setAct(next);
  };
  const renaming = act?.kind === 'rename' ? act.name : null;

  const acting = act?.kind === 'remove' ? runtimes.find(item => item.name === act.name) : undefined;
  const dialog =
    acting === undefined ? null : (
      <RemoveRuntimeDialog
        runtime={acting}
        runtimes={offered}
        words={words}
        machine={machine}
        machineName={machineName}
        changes={changes}
        moveFerret={moveFerret}
        onClose={() => setAct(null)}
        onMachineChanged={() => (onRefresh ?? onRetry)()}
        onRemoved={() => {
          setAct(null);
          if (detail === acting.name) openDetail(null);
          void reload();
        }}
      />
    );

  // A page's Make default fills the control's pick, so the one apply panel is the only way to save it.
  const makeDefault = (name: string): void => {
    changes.clear();
    setPickedDefault(name);
  };

  const runtime = detail === null ? undefined : runtimes.find(item => item.name === detail);
  if (runtime !== undefined)
    return (
      <>
        <RuntimePage
          runtime={runtime}
          data={data}
          machine={machine}
          machineName={machineName}
          online={online}
          onBack={() => openDetail(null)}
          refusal={refusal}
          onAct={open}
          renaming={renaming === runtime.name}
          words={words}
          usage={usage.rows}
          now={now}
          changes={changes}
          reload={reload}
          install={install}
          {...(machine === null
            ? {}
            : {
                onMakeDefault: () => {
                  openDetail(null);
                  makeDefault(runtime.name);
                },
              })}
        />
        {dialog}
      </>
    );

  return (
    <section className="flex min-w-0 flex-col gap-4" data-runtimes-tab="">
      <LoginFileNotices client={client} knownLogins={data.credentials.logins.map(item => item.id)} />
      {state.kind === 'failed' ? (
        <p role="alert" className="m-0 text-cell leading-base text-warn">
          {state.sentence}
        </p>
      ) : null}
      {detail === null ? null : (
        <p role="status" className="m-0 text-cell text-warn" data-runtime-missing="">
          That runtime is not on {machineName} any more.
        </p>
      )}
      <p className="m-0 text-ui text-muted" data-agents-about="">
        What your ferrets run on, on {machineName}. You can add each one more than once, with the same account or
        another.{' '}
        <a
          className="inline-flex min-h-[44px] items-center font-semibold text-accent underline"
          href={tabHref(currentDaemon(), machineName, 'sign-ins')}
          onClick={followInApp}
          data-agents-accounts-link=""
        >
          Accounts and keys
        </a>
      </p>
      {machine === null || !asksDefault(machine, pickedDefault) ? null : (
        <div ref={bringIntoView} className="scroll-mt-4">
          <DefaultRuntimeControl
            machine={machine}
            machineName={machineName}
            runtimes={offered}
            logins={data.credentials.logins}
            words={words}
            changes={changes}
            picked={pickedDefault}
            onPick={setPickedDefault}
            onSaved={() => {
              (onRefresh ?? onRetry)();
              void reload();
            }}
          />
        </div>
      )}
      <AgentsList
        machine={machine}
        rows={rows}
        machineName={machineName}
        takes={data.takes}
        accountsOf={harness =>
          data.credentials.logins.filter(item => offeredAgents(item).includes(harness as never)).length +
          (machine?.tools.some(tool => tool.harness === harness && tool.signIn === 'machine' && tool.installed) ? 1 : 0)
        }
        accountOf={row =>
          data.credentials.logins.find(item => item.id === row.runtime.credential.id)?.email ??
          row.runtime.credential.label ??
          row.words.login
        }
        onAdd={harness => openDetail(`add:${harness}`)}
      />
      <div>
        <a
          className="inline-flex min-h-[44px] items-center text-cell font-semibold text-accent underline"
          href={conversationsHref(currentDaemon())}
          data-import-conversations-link=""
          onClick={followInApp}
        >
          Import conversations
        </a>
      </div>
      {refusal === null ? null : (
        <p className="m-0 text-meta leading-base text-warn" data-runtime-actions-refused="">
          Rename and Remove are off here: {refusal}
        </p>
      )}
      {dialog}
    </section>
  );
}
