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

import { Loading } from '@ferretry/app/ui';
import { daemonHomeHref } from '@ferretry/app';
import {
  type MachineView,
  type RuntimeView,
  profileDisplayName,
  runtimeAccounts,
  runtimeDisplayName,
  terminalSignInWords,
} from '../../../../contract/index.ts';
import { ChevronLeft, ChevronRight, Lock, PowerOff, Plus, TriangleAlert } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { cn } from '../../../ui.ts';
import { Badge, Button } from '../../../ui.ts';

import { runtimeUnavailableReason } from '../../../lib/account-picker-catalog.ts';
import { credentialEmail } from '../../../lib/logins-view.ts';
import { conversationsHref } from '../../../lib/conversations-link.ts';
import { type MoveFerret, moveFerretWith } from '../../../lib/move-ferret.ts';
import { AccountStatus } from '../shell/account-status.tsx';
import { type AccountChanges, useAccountChanges } from '../shell/apply-change-panel.tsx';
import { DisableSwitch, type DisableSwitchParts } from '../shell/disable-switch.tsx';
import { currentDaemon, followInApp, tabHref } from '../shell/machine-route.ts';
import type { MachineTabProps } from '../shell/machine-tab.ts';
import { skippedItems } from '../shell/skipped-model.ts';
import { AddRuntime } from './add-runtime.tsx';
import { DefaultRuntimeControl } from './default-runtime.tsx';
import { InstallHarness, type InstallHarnessProps } from './install-harness.tsx';
import { isDefaultRuntime } from './default-runtime-model.ts';
import { addRuntimeOf, type MachineData, machineDetailHash, useMachineData, useMachineDetail } from './machine-data.ts';
import {
  RemoveRuntimeDialog,
  RenameRuntimeDialog,
  RuntimeActionButtons,
  RuntimeActionsMenu,
} from './runtime-actions.tsx';
import { runtimeActionRefusal } from './runtime-actions-model.ts';
import {
  harnessInstalled,
  launchLabel,
  layerRows,
  modelRows,
  modelSetNote,
  runtimeDefaultModel,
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

/** What the Install of a missing tool needs: the machine's client, and what to do once it is installed. */
type InstallHere = Pick<InstallHarnessProps, 'client' | 'onInstalled'>;

function MissingHarness({ runtime, install }: { readonly runtime: RuntimeView; readonly install: InstallHere }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="m-0 flex flex-wrap items-center gap-1 text-cell text-warn" data-runtime-missing-harness="">
        <TriangleAlert size={14} aria-hidden="true" />
        <span>{harnessName(runtime.harness)} isn’t installed here</span> ·{' '}
        <InstallHarness {...install} harness={runtime.harness} label={harnessName(runtime.harness)} />
      </p>
    </div>
  );
}

/**
 * The mark on a list row for a runtime that cannot start and is not simply waiting for a sign-in: a warning triangle
 * and the words "Can’t start", never the Ready dot. The reason itself is the line under the name.
 */
function CannotStartMark() {
  return (
    <span
      data-status-shape="cannot-start"
      className="inline-flex min-h-[calc(var(--control-h)-0.5rem)] w-4 shrink-0 items-start justify-center py-1 text-warn"
    >
      <TriangleAlert size={14} aria-hidden="true" />
      <span className="sr-only">Can’t start</span>
    </span>
  );
}

/** The mark on a runtime the person switched off: a choice, not a fault, so it is quiet — muted, no warning. */
function OffMark() {
  return (
    <span
      data-status-shape="off"
      className="inline-flex min-h-[calc(var(--control-h)-0.5rem)] w-4 shrink-0 items-start justify-center py-1 text-muted"
    >
      <PowerOff size={14} aria-hidden="true" />
      <span className="sr-only">Off</span>
    </span>
  );
}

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

/** A card's second and later lines start under the name: the status glyph's width (w-4) plus the gap (gap-2). */
const ROW_INDENT = 'pl-6';

/** The switch on a runtime: its own, or its login's when that is what holds it off. */
function RuntimeSwitch({
  runtime,
  machineName,
  online,
  changes,
  reload,
  compact,
  detailsClassName,
  children,
}: {
  readonly runtime: RuntimeView;
  readonly machineName: string;
  readonly online: boolean;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
  readonly compact?: boolean;
  readonly detailsClassName?: string;
  readonly children?: (parts: DisableSwitchParts) => React.ReactNode;
}) {
  return (
    <DisableSwitch
      {...(compact === undefined ? {} : { compact })}
      {...(detailsClassName === undefined ? {} : { className: detailsClassName })}
      {...(children === undefined ? {} : { children })}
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
  const shownName = runtimeDisplayName(runtime, data.runtimes.runtimes, runtimeAccounts(data.credentials.logins));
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
        <h3 className="m-0 mt-2 break-words text-title font-semibold text-fg" data-runtime-title="">
          {shownName}
        </h3>
        <p className="m-0 mt-1 flex items-center gap-2 text-cell text-muted">
          <AccountStatus word={word} showLabel {...(signInWords === undefined ? {} : { label: signInWords })} />
        </p>
        {shownName === runtime.name ? null : (
          <p className="m-0 mt-1 text-meta text-muted" data-runtime-stored-name="">
            Command name: <span className="font-mono break-all">{runtime.name}</span>
          </p>
        )}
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

      <Section title="Credential">
        <a
          href={tabHref(currentDaemon(), machineName, 'sign-ins', runtime.credential.id)}
          onClick={followInApp}
          className="kt-panel flex min-h-control min-w-0 items-center gap-3 p-panel no-underline hover:border-accent hover:no-underline"
          data-runtime-credential={runtime.credential.id}
        >
          <AccountStatus word={word} {...(signInWords === undefined ? {} : { label: signInWords })} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-mono text-row text-fg">{loginLine(runtime, data)}</span>
            <span className="text-cell text-muted">{harnessName(runtime.harness)}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
        </a>
      </Section>

      <Section title="Profile">
        <a
          href={tabHref(currentDaemon(), machineName, 'profiles', runtime.profile)}
          onClick={followInApp}
          className="kt-panel flex min-h-control min-w-0 items-center gap-3 p-panel no-underline hover:border-accent hover:no-underline"
          data-runtime-profile={runtime.profile}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-row font-semibold text-fg">{profileDisplayName(runtime.profile)}</span>
            <span className="text-cell text-muted">{runtimeProfileLine(runtime, profile)}</span>
          </span>
          <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
        </a>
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

      <Section title="Model set">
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

      {runtime.channel === undefined ? null : (
        <Section title="Replies">
          <RepliesSection runtime={runtime} online={online} changes={changes} reload={reload} />
        </Section>
      )}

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
              When Ferretry launches <span className="font-mono">{runtime.name}</span> it adds a locked layer last. You
              can’t edit it here.
            </p>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {runtime.fixedLayer.entries.map(entry => (
                <li key={entry.key} className="kt-panel flex min-w-0 items-center gap-2 px-panel py-row-y text-cell">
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

      <div className="border-t border-border pt-3">
        {canLaunch ? (
          <a
            href={launchHref(currentDaemon(), runtime.wrapper)}
            onClick={event => followInApp(event)}
            className="kt-btn w-full justify-center no-underline hover:no-underline"
            data-variant="primary"
            data-runtime-launch=""
          >
            {launchLabel(runtime, machineName, online, shownName)}
          </a>
        ) : (
          <Button type="button" variant="primary" className="w-full" disabled data-runtime-launch="">
            {launchLabel(runtime, machineName, online, shownName)}
          </Button>
        )}
      </div>
    </section>
  );
}

function RuntimeRow({
  runtime,
  data,
  machine,
  machineName,
  online,
  refusal,
  onAct,
  onMakeDefault,
  changes,
  reload,
  install,
}: {
  readonly runtime: RuntimeView;
  readonly data: MachineData;
  readonly machine: MachineView | null;
  readonly machineName: string;
  readonly online: boolean;
  readonly refusal: string | null;
  readonly onAct: (act: RuntimeAct) => void;
  /** Offered on an agent runtime that is not the default; absent while the machine has not answered. */
  readonly onMakeDefault?: (name: string) => void;
  readonly changes: AccountChanges;
  readonly reload: () => Promise<unknown>;
  readonly install: InstallHere;
}) {
  const showMakeDefault =
    onMakeDefault !== undefined && runtime.disabled === undefined && !isDefaultRuntime(machine, runtime);
  const rowWords = terminalSignInWords(runtime.credential.store, runtimeWord(runtime));
  // Why it cannot start: the one rule the pickers use. A switched-off runtime's own note already says why it is off.
  const cannotStart = runtimeUnavailableReason(runtime);
  const reason = runtime.disabled === undefined ? cannotStart : null;
  const detailsLine = `${loginLine(runtime, data)} · ${profileDisplayName(runtime.profile)} profile · ${runtimeDefaultModel(runtime)}`;
  return (
    <div className="flex flex-col gap-1">
      <div
        className="kt-panel relative flex min-w-0 flex-col gap-1 p-panel has-[a:hover]:border-accent"
        data-runtime-card={runtime.name}
      >
        <RuntimeSwitch
          compact
          detailsClassName={`${ROW_INDENT} empty:hidden`}
          runtime={runtime}
          machineName={machineName}
          online={online}
          changes={changes}
          reload={reload}
        >
          {({ toggle, details }) => (
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                <a
                  href={machineDetailHash(machineName, 'runtimes', runtime.name)}
                  className="flex min-h-control basis-[min(18rem,100%)] grow items-start gap-2 py-1 text-left no-underline after:absolute after:inset-0 after:content-[''] hover:no-underline"
                  data-runtime-row={runtime.name}
                >
                  {/* A hollow ring alone says nothing: a runtime that needs sign-in says so in words, on the row. */}
                  {runtime.disabled !== undefined ? (
                    <OffMark />
                  ) : cannotStart !== null && runtimeWord(runtime) !== 'needs_sign_in' ? (
                    <CannotStartMark />
                  ) : (
                    <AccountStatus
                      word={runtimeWord(runtime)}
                      {...(rowWords === undefined ? {} : { label: rowWords })}
                      {...(runtimeWord(runtime) === 'needs_sign_in' ? { showLabel: true } : {})}
                      className={`min-h-[calc(var(--control-h)-0.5rem)] shrink-0 ${runtimeWord(runtime) === 'needs_sign_in' ? 'items-start py-1 text-meta text-err' : 'w-4 justify-center'}`}
                    />
                  )}
                  <span
                    className="flex min-h-[calc(var(--control-h)-0.5rem)] min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1"
                    data-runtime-name-row=""
                  >
                    <span
                      className="max-w-full shrink-0 break-words text-row font-semibold text-fg"
                      data-runtime-name=""
                      title={runtime.name}
                    >
                      {runtimeDisplayName(runtime, data.runtimes.runtimes, runtimeAccounts(data.credentials.logins))}
                    </span>
                    {isDefaultRuntime(machine, runtime) ? (
                      <Badge tone="ok" className="shrink-0" data-runtime-default-badge="">
                        Default
                      </Badge>
                    ) : null}
                  </span>
                </a>
                <span className="ml-auto flex items-center gap-2">
                  {toggle}
                  <RuntimeActionsMenu
                    runtime={runtime}
                    refusal={refusal}
                    onRename={() => onAct({ kind: 'rename', name: runtime.name })}
                    onRemove={() => onAct({ kind: 'remove', name: runtime.name })}
                    {...(showMakeDefault ? { onMakeDefault: () => onMakeDefault(runtime.name) } : {})}
                  />
                </span>
              </div>
              {reason === null ? null : (
                <span
                  className={`${ROW_INDENT} text-cell font-semibold text-warn [overflow-wrap:anywhere]`}
                  data-runtime-reason=""
                >
                  {reason}
                </span>
              )}
              <span
                className={`${ROW_INDENT} text-cell text-muted [overflow-wrap:anywhere]`}
                title={detailsLine}
                data-runtime-details=""
              >
                <span className="font-mono">{loginLine(runtime, data)}</span> · {profileDisplayName(runtime.profile)}{' '}
                profile · {runtimeDefaultModel(runtime)}
              </span>
              {details}
            </>
          )}
        </RuntimeSwitch>
        <SkippedLine name={runtime.name} items={skippedItems(runtime)} className={ROW_INDENT} />
      </div>
      {harnessInstalled(machine, runtime.harness) ? null : <MissingHarness runtime={runtime} install={install} />}
    </div>
  );
}

/** A rename or a removal the person opened, by the runtime's name. */
interface RuntimeAct {
  readonly kind: 'rename' | 'remove';
  readonly name: string;
}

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
  // The Install of a missing tool: afterwards the machine and the runtimes are read again, so the "isn’t installed" notes go.
  const install: InstallHere = {
    client,
    onInstalled: () => {
      (onRefresh ?? onRetry)();
      void reload();
    },
  };
  const [detail, openDetail] = useMachineDetail(machineName, 'runtimes');
  const [addingByHand, setAdding] = useState(false);
  // A link to `add:<tool>` opens the add form with that tool picked (Add a login leads here for a tool with no login).
  const addFor = addRuntimeOf(detail);
  const adding = addingByHand || addFor !== undefined;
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
  if (machine !== null && !machine.setUp && !adding)
    return (
      <div className="kt-panel flex flex-col items-start gap-2 p-panel" data-runtimes-not-set-up="">
        <h3 className="m-0 text-row font-semibold text-fg">No runtimes on {machineName} yet</h3>
        <p className="m-0 text-cell leading-base text-muted">
          Finish setting it up above to bring in your Claude Code and Codex setup. Every ready login gets a runtime by
          itself.
        </p>
        <Button type="button" variant="primary" data-add-runtime="" onClick={start}>
          Advanced: add a runtime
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
      <AddRuntime
        data={data}
        reload={reload}
        changes={changes}
        machine={machine}
        machineName={machineName}
        online={online}
        {...(addFor === undefined ? {} : { tool: addFor })}
        {...(pollMs === undefined ? {} : { pollMs })}
        onFinish={open => {
          setAdding(false);
          openDetail(open);
        }}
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
          <p className="m-0 text-cell leading-base text-muted">
            Add a login and its runtime appears here by itself. Or build one by hand under Advanced.
          </p>
          <Button type="button" variant="primary" data-add-runtime="" onClick={start}>
            Advanced: add a runtime
          </Button>
        </div>
      ) : (
        <>
          {machine === null ? null : (
            <div ref={defaultRef} className="scroll-mt-4">
              <DefaultRuntimeControl
                machine={machine}
                machineName={machineName}
                runtimes={runtimes}
                accounts={runtimeAccounts(data.credentials.logins)}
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
            <p className="m-0 text-cell text-muted" data-runtimes-count="">
              {runtimes.length} {runtimes.length === 1 ? 'runtime' : 'runtimes'} on {machineName}
            </p>
            <span className="flex flex-wrap gap-2">
              <Button type="button" variant="ghost" data-add-runtime="" onClick={start}>
                <Plus size={16} aria-hidden="true" />
                Advanced
              </Button>
              <a
                className="inline-flex min-h-control items-center text-cell font-semibold text-accent underline"
                href={conversationsHref(currentDaemon())}
                data-import-conversations-link=""
                onClick={followInApp}
              >
                Import conversations
              </a>
            </span>
          </div>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {runtimes.map(item => (
              <li key={item.name}>
                <RuntimeRow
                  runtime={item}
                  data={data}
                  machine={machine}
                  machineName={machineName}
                  online={online}
                  refusal={refusal}
                  onAct={open}
                  {...(machine === null ? {} : { onMakeDefault: makeDefault })}
                  changes={changes}
                  reload={reload}
                  install={install}
                />
              </li>
            ))}
          </ul>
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
