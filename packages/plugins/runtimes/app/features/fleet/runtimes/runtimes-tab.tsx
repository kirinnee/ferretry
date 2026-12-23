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

import { loginWords } from '../../../lib/login-words.ts';
import { toolTitle } from '../../../lib/tool-title.ts';
import { Fold, Loading } from '@ferretry/app/ui';
import { daemonHomeHref } from '@ferretry/app';
import {
  type MachineView,
  type RuntimeView,
  profileDisplayName,
  RUNTIMES_PAGE,
  runtimeAccounts,
  terminalSignInWords,
} from '../../../../contract/index.ts';
import { ChevronLeft, ChevronRight, Lock, Plus } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useUsageRows } from '../../../hooks/use-usage-rows.ts';
import { Badge, Button, cn, useNow } from '../../../ui.ts';
import { credentialEmail } from '../../../lib/logins-view.ts';
import { notChosen } from '../../../lib/chosen-runtimes.ts';
import { conversationsHref } from '../../../lib/conversations-link.ts';
import { type MoveFerret, moveFerretWith } from '../../../lib/move-ferret.ts';
import { AccountStatus } from '../shell/account-status.tsx';
import { type AccountChanges, useAccountChanges } from '../shell/apply-change-panel.tsx';
import { DisableSwitch } from '../shell/disable-switch.tsx';
import { currentDaemon, followInApp, tabHref } from '../shell/machine-route.ts';
import type { MachineTabProps } from '../shell/machine-tab.ts';
import { skippedItems } from '../shell/skipped-model.ts';
import { AddLogin } from './add-login.tsx';
import { AddRuntime } from './add-runtime.tsx';
import { DefaultRuntimeControl } from './default-runtime.tsx';
import { HowItWorks } from './how-it-works.tsx';
import { InstallHarness } from './install-harness.tsx';
import { addRuntimeDetail, addRuntimeOf, type MachineData, useMachineData, useMachineDetail } from './machine-data.ts';
import { RemoveRuntimeDialog, RenameRuntimeDialog, RuntimeActionButtons } from './runtime-actions.tsx';
import { runtimeActionRefusal } from './runtime-actions-model.ts';
import { type InstallHere, type RuntimeAct, RuntimeList } from './runtime-list.tsx';
import {
  harnessInstalled,
  launchLabel,
  layerRows,
  modelRows,
  modelSetNote,
  runtimeProfileLine,
} from './runtimes-model.ts';
import { RepliesSection } from './replies-section.tsx';
import { SkippedLine } from './skipped-line.tsx';
import { harnessName } from '../../../../contract/harness-words.ts';

/** The status shape a runtime shows: its login's. */
const runtimeWord = (runtime: RuntimeView) => runtime.credential.status ?? 'checking';

const loginLine = (runtime: RuntimeView, data: MachineData): string => {
  const credential = data.credentials.logins.find(item => item.id === runtime.credential.id);
  const email = credential === undefined ? 'Unknown login' : credentialEmail(credential);
  return runtime.credential.label === undefined ? email : `${email} (${runtime.credential.label})`;
};

/**
 * The link to the New session form with this runtime picked, by its wrapper. A hint only: the form decides.
 *
 * The address is Ferrets' `new-ferret` screen (`new`, per daemon), which reads `?agent=`.
 */
export const launchHref = (daemon: string | null, wrapper: string): string =>
  `${daemon === null ? '' : daemonHomeHref(daemon)}/new?agent=${encodeURIComponent(wrapper)}`;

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
  readonly onAct: (act: RuntimeAct) => void;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
  readonly install: InstallHere;
}

/** The switch on a runtime: its own, or its login's when that is what holds it off. */
function RuntimeSwitch({
  runtime,
  machineName,
  online,
  changes,
  reload,
}: {
  readonly runtime: RuntimeView;
  readonly machineName: string;
  readonly online: boolean;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
}) {
  return (
    <DisableSwitch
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
  changes,
  reload,
  install,
}: RuntimePageProps) {
  const installed = harnessInstalled(machine, runtime.harness);
  const word = runtimeWord(runtime);
  const profile = data.profiles.profiles.find(item => item.name === runtime.profile);
  const layers = profile === undefined ? [] : layerRows(profile, data.components, runtime.harness);
  const models = modelRows(runtime);
  const canLaunch = online && runtime.launch.available;
  const signInWords = terminalSignInWords(runtime.credential.store, word);
  const login = loginWords(data.runtimes.runtimes, data.credentials.logins).get(runtime.credential.id);
  const title = toolTitle(runtime, data.runtimes.runtimes);
  const spoken = `${login?.name ?? runtime.credential.id} in ${title}`;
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
          {RUNTIMES_PAGE}
        </Button>
        <h3 className="m-0 mt-2 break-words text-title font-semibold text-fg" data-runtime-title="">
          {login?.name}
          <span className="block text-ui font-normal text-muted">in {title}</span>
        </h3>
        <p className="m-0 mt-1 flex items-center gap-2 text-cell text-muted">
          <AccountStatus word={word} showLabel {...(signInWords === undefined ? {} : { label: signInWords })} />
        </p>
        <div className="mt-3 flex flex-col gap-1">
          <RuntimeActionButtons
            runtime={runtime}
            refusal={refusal}
            onRename={() => onAct({ kind: 'rename', name: runtime.name })}
            onRemove={() => onAct({ kind: 'remove', name: runtime.name })}
          />
          {refusal === null ? null : (
            <p className="m-0 text-meta leading-base text-warn" data-runtime-actions-refused="">
              {refusal}
            </p>
          )}
        </div>
      </div>

      <RuntimeSwitch runtime={runtime} machineName={machineName} online={online} changes={changes} reload={reload} />

      <SkippedLine name={runtime.name} items={skippedItems(runtime)} />

      {installed ? null : (
        <div role="status" className="kt-panel flex flex-col gap-1 p-panel" data-runtime-note="missing">
          <p className="m-0 text-row font-semibold text-fg">{harnessName(runtime.harness)} isn’t installed here</p>
          <p className="m-0 text-cell text-muted">Install it on {machineName} to launch this runtime.</p>
          <InstallHarness
            {...install}
            harness={runtime.harness}
            label={harnessName(runtime.harness)}
            className="w-fit cursor-pointer border-0 bg-transparent p-0 text-cell font-semibold text-accent underline"
          />
        </div>
      )}
      {word === 'needs_sign_in' ? (
        <div role="status" className="kt-panel flex flex-col gap-1 p-panel" data-runtime-note="sign-in">
          <p className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
            <AccountStatus word="needs_sign_in" /> This login needs sign-in
          </p>
          <p className="m-0 text-cell text-muted">Sign in once and every runtime that uses it can launch.</p>
          <a
            href={tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id)}
            onClick={followInApp}
            className="text-cell font-semibold text-accent underline"
            data-runtime-sign-in=""
          >
            Sign in
          </a>
        </div>
      ) : null}
      {word === 'refresh_due' ? (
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
          <AccountStatus word={word} {...(signInWords === undefined ? {} : { label: signInWords })} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-row text-fg">{login?.name}</span>
            <span className="truncate text-cell text-muted">{loginLine(runtime, data)}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
        </a>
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
                  When Ferretry launches <span className="font-mono">{runtime.name}</span> it adds a locked layer last.
                  You can’t edit it here.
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
            {launchLabel(runtime, machineName, online, spoken)}
          </a>
        ) : (
          <Button type="button" variant="primary" className="w-full" disabled data-runtime-launch="">
            {launchLabel(runtime, machineName, online, spoken)}
          </Button>
        )}
      </div>
    </section>
  );
}

/** The default is marked on its own row and changed from a row's menu: its box is drawn only while a change waits, or something is wrong. */
const asksDefault = (machine: MachineView, picked: string | null): boolean =>
  picked !== null || machine.defaultRuntime === null || (machine.notices ?? []).length > 0;

export interface RuntimesTabOptions {
  /** Supplied in tests. */
  readonly pollMs?: number;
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
  pollMs,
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
  // A link to `add:<login or tool>` opens the form that sets a tool up on it (a card's Add another way, and Add a login for a tool with no login).
  const addFor = addRuntimeOf(detail);
  const [act, setAct] = useState<RuntimeAct | null>(null);
  const [pickedDefault, setPickedDefault] = useState<string | null>(null);
  const defaultRef = useRef<HTMLDivElement | null>(null);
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
          Finish setting it up above to bring in your Claude Code and Codex setup. Every ready login gets a runtime by
          itself.
        </p>
        <Button type="button" variant="primary" data-add-runtime="" onClick={start}>
          Add a login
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

  if (adding)
    return (
      <AddLogin
        machineName={machineName}
        onBack={() => setAdding(false)}
        onAdded={login => {
          void reload().then(next => {
            setAdding(false);
            // Most logins run at once in a tool Ferretry picks; one that does not is asked for its tool here.
            const runs = next?.runtimes.runtimes.some(runtime => runtime.credential.id === login) ?? true;
            openDetail(runs ? null : addRuntimeDetail(login));
          });
        }}
      />
    );

  if (addFor !== undefined)
    return (
      <AddRuntime
        data={data}
        reload={reload}
        changes={changes}
        machine={machine}
        machineName={machineName}
        online={online}
        tool={addFor}
        {...(pollMs === undefined ? {} : { pollMs })}
        onFinish={openDetail}
      />
    );

  const open = (next: RuntimeAct): void => {
    changes.clear();
    setAct(next);
  };

  const acting = act === null ? undefined : data.runtimes.runtimes.find(item => item.name === act.name);
  const dialog =
    act === null || acting === undefined ? null : act.kind === 'rename' ? (
      <RenameRuntimeDialog
        runtime={acting}
        runtimes={data.runtimes.runtimes}
        accounts={runtimeAccounts(data.credentials.logins)}
        machineName={machineName}
        changes={changes}
        onClose={() => setAct(null)}
        onRenamed={name => {
          setAct(null);
          // The page follows the runtime to its new name; the list simply reads again.
          if (detail === acting.name) openDetail(name);
          void reload();
        }}
      />
    ) : (
      <RemoveRuntimeDialog
        runtime={acting}
        runtimes={data.runtimes.runtimes}
        accounts={runtimeAccounts(data.credentials.logins)}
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

  const runtime = detail === null ? undefined : data.runtimes.runtimes.find(item => item.name === detail);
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
          changes={changes}
          reload={reload}
          install={install}
        />
        {dialog}
      </>
    );

  const runtimes = data.runtimes.runtimes;
  const unasked = notChosen(runtimes, data.credentials.logins, machine?.defaultRuntime);
  const offered = runtimes.filter(runtime => !unasked.has(runtime.name));
  // A row's Make default fills the control's pick, so the one apply panel is the only way to save it.
  const makeDefault = (name: string): void => {
    changes.clear();
    setPickedDefault(name);
    defaultRef.current?.scrollIntoView?.({ block: 'nearest' });
  };
  return (
    <section className="flex min-w-0 flex-col gap-4" data-runtimes-tab="">
      {state.kind === 'failed' ? (
        <p role="alert" className="m-0 text-cell leading-base text-warn">
          {state.sentence}
        </p>
      ) : null}
      {detail === null ? null : (
        <p role="status" className="m-0 text-cell text-warn" data-runtime-missing="">
          There is no runtime {detail} on {machineName} any more.
        </p>
      )}
      {runtimes.length === 0 ? (
        <div className="kt-panel flex flex-col items-start gap-2 p-panel" data-runtimes-empty="">
          <h3 className="m-0 text-row font-semibold text-fg">No runtimes on {machineName} yet</h3>
          <p className="m-0 text-cell leading-base text-muted">Add a login and its runtime appears here by itself.</p>
          <Button type="button" variant="primary" data-add-runtime="" onClick={start}>
            Add a login
          </Button>
        </div>
      ) : (
        <>
          {machine === null || !asksDefault(machine, pickedDefault) ? null : (
            <div ref={defaultRef} className="scroll-mt-4">
              <DefaultRuntimeControl
                machine={machine}
                machineName={machineName}
                runtimes={offered}
                logins={data.credentials.logins}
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
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <p className="m-0 text-cell text-muted">Your logins, and the tools ferrets use on each.</p>
            <Button type="button" variant="ghost" className="min-h-[44px]" data-add-runtime="" onClick={start}>
              <Plus size={16} aria-hidden="true" />
              Add a login
            </Button>
          </div>
          <RuntimeList
            data={data}
            machine={machine}
            machineName={machineName}
            online={online}
            usage={usage.rows}
            usageSettled={usage.settled}
            now={now}
            refusal={refusal}
            onAct={open}
            {...(machine === null ? {} : { onMakeDefault: makeDefault })}
            changes={changes}
            reload={reload}
            install={install}
            onAddWay={login => openDetail(addRuntimeDetail(login))}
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
        </>
      )}
      {dialog}
    </section>
  );
}
