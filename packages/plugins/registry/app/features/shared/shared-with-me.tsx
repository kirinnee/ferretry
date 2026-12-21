/**
 * Subscriptions (/shared, and Sharing › Subscriptions): the publishers this browser subscribes to, and a store page
 * of what each one shares — every item with its version, and Install or Installed (&B131 A3).
 *
 * Only a verified, signed manifest is ever listed. A registry that did not verify shows its problem and
 * nothing else. The person's own label for a publisher comes first; the publisher's own name never
 * stands in for it. Signed lists and the items opened here are kept in this browser for offline use.
 */

import { type FormEvent, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import type { SharedRegistryManifestEntry, SignedRegistryManifest } from '../../../contract/wire/index.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { MemberSubscription } from '../../lib/member-keys.ts';
import { Button, Spinner, useBusyAction } from '@ferretry/app/ui';
import { FailureLine } from '../registries/registry-parts.tsx';
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import { AccessRefused } from './access-refused.tsx';
import { SavedCopyInfo } from './saved-copy-info.tsx';
import type { Attempt, SharedRegistryView, SharedController } from './shared-controller.ts';
import {
  INSTALL,
  LEAVE,
  LEAVE_NOTE,
  LEFT_SENTENCE,
  NOTHING_SHARED,
  ONLINE_ONLY,
  PINNED_NOTE,
  publisherLine,
  SHARED_WITH_ME,
  UNLOCK_BUTTON,
  UNLOCK_NOTE,
} from './shared-model.ts';
import {
  BACK_TO_MACHINES,
  CANCEL,
  CONFIRM_LEAVE,
  CONFIRM_LEAVE_YES,
  type CardState,
  cardState,
  isRefused,
  KEEP,
  LOADING_REGISTRIES,
  NAME_LABEL,
  NAME_NOT_SAVED,
  nameProblem,
  NO_ITEMS,
  OPENING_ITEM,
  RENAME,
  SAVE_NAME,
  TRY_AGAIN,
  stoppedAnsweringLine,
  withdrawnSummary,
  WORKING,
  withoutSavedCopy,
} from './shared-screens-model.ts';
import {
  type InstalledFromPublisher,
  type InstalledItem,
  itemNames,
  registryCopies,
  useInstalledFromPublisher,
} from './shared-installs.ts';
import { InstalledControls } from './store-row-actions.tsx';
import { PublisherPulls } from './publisher-pulls.tsx';
import { useReportedWithdrawals } from './use-reported-withdrawals.ts';
import { EndedAccessInstalls } from './ended-access-installs.tsx';
import { WithdrawnInstalled } from './withdrawn-installed.tsx';
import { offeredText } from './store-row-model.ts';
import { Fingerprint, SharedPage } from './shared-parts.tsx';
import {
  type ChooseInstall,
  ChooseInstallContext,
  type InstallMachine,
  type OpenedSharedItem,
  SharedItemSheet,
} from './shared-item-sheet.tsx';

type SharedPort = Pick<
  SharedController,
  'list' | 'browse' | 'unlock' | 'openItem' | 'versions' | 'openVersion' | 'leave' | 'forget' | 'rename' | 'tryAgain'
> &
  Partial<Pick<SharedController, 'removeSavedCopy' | 'closeItem'>>;

interface SharedWithMeProps {
  readonly members: SharedPort;
  /** The machines this browser is paired with. None means no Install button. */
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  readonly onHome?: () => void;
  /** One tab of the Sharing page: no page frame, no way back to the machine list. */
  readonly embedded?: boolean;
  /** With no machine listed, Install asks the person for one (the daemon-less /shared). */
  readonly chooseInstall?: ChooseInstall;
}

export function SharedWithMe({
  members,
  machines,
  installHost,
  onHome,
  embedded = false,
  chooseInstall,
}: SharedWithMeProps) {
  const [subs, setSubs] = useState<readonly MemberSubscription[] | null>(null);
  const [left, setLeft] = useState(false);
  const reload = useCallback(async (): Promise<void> => {
    setSubs(await members.list());
  }, [members]);
  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <ChooseInstallContext.Provider value={chooseInstall}>
      <SharedPage title={SHARED_WITH_ME} embedded={embedded}>
        {left ? (
          <p className="m-0 text-cell text-ok" role="status" data-shared-left="">
            {LEFT_SENTENCE}
          </p>
        ) : null}
        {subs === null ? (
          <p className="m-0 text-cell text-muted" role="status">
            {LOADING_REGISTRIES}
          </p>
        ) : subs.length === 0 ? (
          <p className="m-0 text-cell text-muted" data-shared-empty="">
            {NOTHING_SHARED}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-sm p-0" aria-label="Publishers">
            {subs.map(sub => (
              <li key={sub.daemonId} className="min-w-0">
                <PublisherCard
                  sub={sub}
                  members={members}
                  machines={machines}
                  {...(installHost === undefined ? {} : { installHost })}
                  onChanged={() => void reload()}
                  onLeft={() => {
                    setLeft(true);
                    void reload();
                  }}
                />
              </li>
            ))}
          </ul>
        )}
        {embedded || onHome === undefined ? null : (
          <div>
            <Button type="button" variant="ghost" className="kt-btn--flush-start" onClick={onHome} data-shared-home="">
              {BACK_TO_MACHINES}
            </Button>
          </div>
        )}
      </SharedPage>
    </ChooseInstallContext.Provider>
  );
}

function PublisherCard({
  sub,
  members,
  machines,
  installHost,
  onChanged,
  onLeft,
}: {
  readonly sub: MemberSubscription;
  readonly members: SharedPort;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  readonly onChanged: () => void;
  readonly onLeft: () => void;
}) {
  const line = publisherLine(sub);
  const [state, setState] = useState<CardState>(isRefused(sub) ? { kind: 'refused' } : { kind: 'loading' });
  const [renaming, setRenaming] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaveFailure, setLeaveFailure] = useState<string | null>(null);
  /** Which press is working, so only that button shows the spinner. */
  const [working, setWorking] = useState<'unlock' | 'leave' | null>(null);
  const busy = working !== null;

  const load = useCallback(async (): Promise<void> => {
    setState({ kind: 'loading' });
    setState(cardState(await members.browse(sub)));
  }, [members, sub]);
  const installed = useInstalledFromPublisher(sub.daemonId, machines, installHost);
  const routed = useDaemonClient();
  const reportClient = installHost?.createClient ?? routed;
  /** The lists the publisher answered live (never a saved copy), as it signed them. */
  const answeredLists = useMemo(
    () =>
      state.kind === 'ok'
        ? state.blocks.flatMap(block =>
            block.kind === 'ok' && block.view.offline !== true && block.view.signed !== undefined
              ? [block.view.signed as SignedRegistryManifest]
              : [],
          )
        : [],
    [state],
  );
  useReportedWithdrawals(answeredLists, machines, reportClient, installed.refresh);
  const refused = isRefused(sub);
  useEffect(() => {
    if (!refused) void load();
  }, [refused, load]);

  const unlock = async (): Promise<void> => {
    if (busy) return;
    setWorking('unlock');
    const attempt = await members.unlock(sub);
    setWorking(null);
    if (attempt.kind === 'ok') await load();
    else
      setState(
        attempt.kind === 'refused' ? { kind: 'refused' } : { kind: 'failed', sentence: attempt.problem.sentence },
      );
  };

  const leave = async (): Promise<void> => {
    if (busy) return;
    setWorking('leave');
    const attempt = await members.leave(sub);
    setWorking(null);
    if (attempt.kind === 'ok') onLeft();
    else if (attempt.kind === 'refused') setState({ kind: 'refused' });
    else setLeaveFailure(attempt.problem.sentence);
    setConfirmLeave(false);
  };

  return (
    <article className="kt-panel flex min-w-0 flex-col gap-xs p-panel" data-shared-publisher={sub.daemonId}>
      <header className="flex min-w-0 flex-col gap-xs">
        {renaming ? (
          <RenameForm
            current={sub.ownLabel}
            onSave={async next => {
              const saved = await members.rename(sub.daemonId, next);
              if (saved) {
                setRenaming(false);
                onChanged();
              }
              return saved;
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-xs">
            <h2 className="m-0 min-w-0 flex-1 break-words text-row font-semibold text-fg" data-publisher-label="">
              {line.label}
            </h2>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRenaming(true)} data-publisher-rename="">
              {RENAME}
              <span className="sr-only"> {line.label}</span>
            </Button>
          </div>
        )}
        <Fingerprint head={line.fingerprint} full={line.fingerprintFull} />
      </header>
      <CardBody
        state={state}
        sub={sub}
        members={members}
        machines={machines}
        {...(installHost === undefined ? {} : { installHost })}
        busy={busy}
        unlocking={working === 'unlock'}
        installed={installed}
        onUnlock={() => void unlock()}
        onAgain={() => void load()}
        onCopyRemoved={registryId => setState(current => withoutSavedCopy(current, registryId))}
        onRefused={() => setState({ kind: 'refused' })}
        onTryAgain={async () => {
          const attempt = await members.tryAgain(sub);
          if (attempt.kind === 'ok') onChanged();
          return attempt;
        }}
        onForget={async () => {
          await members.forget(sub.daemonId);
          onChanged();
        }}
        label={line.label}
      />
      {state.kind === 'refused' ? null : (
        <PublisherPulls
          publisherId={sub.daemonId}
          publisherName={sub.daemonName}
          label={line.label}
          machines={machines}
          {...(installHost === undefined ? {} : { installHost })}
          installs={installed.all}
          unchecked={installed.unchecked}
          onChanged={() => {
            installed.refresh();
            onChanged();
          }}
        />
      )}
      {state.kind === 'refused' ? null : (
        <div className="flex min-w-0 flex-col items-start gap-xs">
          {leaveFailure === null ? null : <FailureLine sentence={leaveFailure} />}
          {confirmLeave ? (
            <fieldset className="m-0 flex border-0 p-0 min-w-0 flex-col items-start gap-xs" aria-label={CONFIRM_LEAVE}>
              <p className="m-0 text-cell text-muted">{LEAVE_NOTE}</p>
              <p className="m-0 text-cell font-semibold text-fg">{CONFIRM_LEAVE}</p>
              <div className="flex flex-wrap gap-xs">
                <Button
                  type="button"
                  variant="danger"
                  busy={working === 'leave'}
                  busyLabel={WORKING}
                  disabled={busy}
                  onClick={() => void leave()}
                  data-publisher-leave-yes=""
                >
                  {CONFIRM_LEAVE_YES}
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmLeave(false)}
                  data-publisher-leave-keep=""
                >
                  {KEEP}
                </Button>
              </div>
            </fieldset>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="kt-btn--flush-start"
              onClick={() => setConfirmLeave(true)}
              data-publisher-leave=""
            >
              {LEAVE}
              <span className="sr-only"> {line.label}</span>
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

function RenameForm({
  current,
  onSave,
  onCancel,
}: {
  readonly current: string;
  readonly onSave: (label: string) => Promise<boolean>;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const [value, setValue] = useState(current);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    const bad = nameProblem(value);
    if (bad !== null) {
      setProblem(bad);
      return;
    }
    setProblem((await onSave(value.trim())) ? null : NAME_NOT_SAVED);
  };
  const { run, pending, spinner, error } = useBusyAction(save);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void run();
  };
  return (
    <form className="flex min-w-0 flex-col gap-xs" onSubmit={submit} data-publisher-rename-form="">
      <label htmlFor={id} className="text-meta font-semibold text-muted">
        {NAME_LABEL}
      </label>
      <input
        id={id}
        className="kt-input"
        value={value}
        onChange={event => setValue(event.target.value)}
        aria-invalid={problem !== null}
        data-publisher-rename-input=""
      />
      {problem === null && error === null ? null : (
        <p className="m-0 text-cell text-err" role="alert">
          {problem ?? error}
        </p>
      )}
      <div className="flex flex-wrap gap-xs">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          busy={spinner}
          busyLabel={WORKING}
          disabled={pending}
          data-publisher-rename-save=""
        >
          {SAVE_NAME}
        </Button>
        <Button type="button" size="sm" disabled={pending} onClick={onCancel} data-publisher-rename-cancel="">
          {CANCEL}
        </Button>
      </div>
    </form>
  );
}

function CardBody({
  state,
  sub,
  members,
  machines,
  installHost,
  busy,
  unlocking,
  installed,
  label,
  onUnlock,
  onAgain,
  onCopyRemoved,
  onRefused,
  onTryAgain,
  onForget,
}: {
  readonly state: CardState;
  readonly sub: MemberSubscription;
  readonly members: SharedPort;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  readonly busy: boolean;
  /** The unlock press is the one working. */
  readonly unlocking: boolean;
  readonly installed: InstalledFromPublisher;
  readonly label: string;
  readonly onUnlock: () => void;
  readonly onAgain: () => void;
  readonly onCopyRemoved: (registryId: string) => void;
  readonly onRefused: () => void;
  readonly onTryAgain: () => Promise<Attempt<void>>;
  readonly onForget: () => Promise<void>;
}) {
  switch (state.kind) {
    case 'loading':
      return (
        <p className="m-0 text-cell text-muted" role="status">
          {LOADING_REGISTRIES}
        </p>
      );
    case 'refused':
      return (
        <>
          <AccessRefused label={label} level={3} onTryAgain={onTryAgain} onForget={onForget} />
          <EndedAccessInstalls
            copies={registryCopies(installed.all)}
            {...(installHost === undefined ? {} : { installHost })}
            onRemoved={installed.refresh}
          />
        </>
      );
    case 'locked':
      return (
        <div className="flex min-w-0 flex-col items-start gap-xs" data-shared-locked="">
          <p className="m-0 text-cell text-fg">{UNLOCK_NOTE}</p>
          <Button
            type="button"
            variant="primary"
            busy={unlocking}
            busyLabel={WORKING}
            disabled={busy}
            onClick={onUnlock}
            data-publisher-unlock=""
          >
            {UNLOCK_BUTTON}
          </Button>
        </div>
      );
    case 'offline':
      return (
        <div className="flex min-w-0 flex-col items-start gap-xs" data-shared-offline="">
          <p className="m-0 text-cell text-fg">{ONLINE_ONLY}</p>
          {installed.all.length === 0 ? null : (
            <p className="m-0 text-cell text-fg" data-shared-stopped="">
              {stoppedAnsweringLine(label, undefined)}
            </p>
          )}
          <Button type="button" size="sm" onClick={onAgain} data-publisher-again="">
            {TRY_AGAIN}
          </Button>
        </div>
      );
    case 'failed':
      return <FailureLine sentence={state.sentence} again onAgain={onAgain} againLabel={TRY_AGAIN} />;
    case 'ok':
      return (
        <div className="flex min-w-0 flex-col gap-sm">
          {state.notice === undefined ? null : (
            <p className="m-0 text-meta text-muted" role="status">
              {state.notice}
            </p>
          )}
          <p className="m-0 text-meta text-muted" data-shared-pinned="">
            {PINNED_NOTE}
          </p>
          {state.blocks.map(block =>
            block.kind === 'problem' ? (
              <section
                key={block.registryId}
                className="flex min-w-0 flex-col gap-xs"
                data-shared-registry={block.registryId}
              >
                <h3 className="m-0 break-words text-cell font-semibold text-fg">{block.name}</h3>
                <p className="m-0 text-cell text-err" data-shared-registry-problem="">
                  {block.sentence}
                </p>
                {block.view === undefined ? null : (
                  <SavedCopyInfo
                    view={block.view}
                    publisherLabel={label}
                    copiesKeepWorking={installed.all.length > 0}
                    {...(members.removeSavedCopy === undefined
                      ? {}
                      : { remove: () => members.removeSavedCopy!(sub.daemonId, block.registryId) })}
                    onRemoved={() => onCopyRemoved(block.registryId)}
                    onAgain={onAgain}
                  />
                )}
                <Button type="button" size="sm" variant="ghost" className="self-start" onClick={onAgain}>
                  Refresh
                </Button>
              </section>
            ) : (
              <section
                key={block.registryId}
                className="flex min-w-0 flex-col gap-xs"
                data-shared-registry={block.registryId}
              >
                <h3 className="m-0 break-words text-cell font-semibold text-fg">{block.name}</h3>
                <SavedCopyInfo
                  view={block.view}
                  publisherLabel={label}
                  copiesKeepWorking={installed.all.length > 0}
                  privacy={state.blocks.find(one => one.view?.saved !== undefined)?.registryId === block.registryId}
                  {...(members.removeSavedCopy === undefined
                    ? {}
                    : { remove: () => members.removeSavedCopy!(sub.daemonId, block.registryId) })}
                  onRemoved={() => onCopyRemoved(block.registryId)}
                  onAgain={onAgain}
                />
                {block.items.length === 0 && block.withdrawn.length === 0 ? (
                  <p className="m-0 text-cell text-muted">{NO_ITEMS}</p>
                ) : null}
                <ul className="m-0 flex list-none flex-col gap-xs p-0" aria-label={`Items in ${block.name}`}>
                  {block.items.map(item => (
                    <li key={item.entry.itemId} className="min-w-0">
                      <StoreItemRow
                        sub={sub}
                        installed={installed.forRegistry(block.registryId).get(item.entry.itemId)}
                        view={block.view}
                        entry={item.entry}
                        title={item.title}
                        summary={item.summary}
                        members={members}
                        machines={machines}
                        {...(installHost === undefined ? {} : { installHost })}
                        onRefused={onRefused}
                        onChanged={() => {
                          void installed.refresh();
                          onAgain();
                        }}
                      />
                    </li>
                  ))}
                </ul>
                <WithdrawnNote
                  withdrawn={block.withdrawn}
                  installed={installed.forRegistry(block.registryId)}
                  {...(installHost === undefined ? {} : { installHost })}
                  onRemoved={() => {
                    installed.refresh();
                    onAgain();
                  }}
                />
              </section>
            ),
          )}
        </div>
      );
  }
}

function WithdrawnNote({
  withdrawn,
  installed,
  installHost,
  onRemoved,
}: {
  readonly withdrawn: readonly { readonly itemId: string }[];
  /** What this person has installed from THIS registry only, by item id. */
  readonly installed: ReadonlyMap<string, InstalledItem>;
  readonly installHost?: InstallHost;
  readonly onRemoved: () => void;
}) {
  const summary = withdrawnSummary(withdrawn, itemNames(installed));
  if (summary.installed.length === 0 && summary.rest === null) return null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-shared-withdrawn="">
      {summary.installed.map(item => {
        const held = installed.get(item.itemId);
        return held === undefined ? null : (
          <WithdrawnInstalled
            key={item.itemId}
            itemId={item.itemId}
            installed={held}
            {...(installHost === undefined ? {} : { installHost })}
            onRemoved={onRemoved}
          />
        );
      })}
      {summary.rest === null ? null : <p className="m-0 text-meta text-muted">{summary.rest}</p>}
    </div>
  );
}

/**
 * ONE ITEM ON A STORE PAGE (&B131 A3): its name and version (the title says both), one line of what it is, and what you can do with it.
 *
 * Subscribing installs nothing: the right side is **Install** (or nothing, with no machine paired to install on) until
 * this browser's machines hold it, and then the installed version (&B131 B4): "Installed v2", or "Installed v2 · Update
 * available" with See changes, Update, Stay, Skip and Move to version. Opening the name or Install shows the item's
 * full review and the install hand-off. Nothing updates by itself (owner-approved).
 */
function StoreItemRow({
  sub,
  installed,
  view,
  entry,
  title,
  summary,
  members,
  machines,
  installHost,
  onRefused,
  onChanged,
}: {
  readonly sub: MemberSubscription;
  /** What one of this browser's machines holds of this item, or nothing. */
  readonly installed: InstalledItem | undefined;
  readonly view: SharedRegistryView;
  readonly entry: SharedRegistryManifestEntry;
  readonly title: string;
  readonly summary: string;
  readonly members: SharedPort;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  readonly onRefused: () => void;
  /** The machines' install records changed: read them again. */
  readonly onChanged: () => void;
}) {
  const choose = useContext(ChooseInstallContext);
  const [failure, setFailure] = useState<string | null>(null);
  const [shown, setShown] = useState<OpenedSharedItem | null>(null);
  const needsPublisher = view.offline === true && view.saved?.itemIds.includes(entry.itemId) !== true;
  useEffect(
    () => () => members.closeItem?.(sub.daemonId, view.registryId, entry.itemId),
    [members, sub.daemonId, view.registryId, entry.itemId],
  );
  const open = async (): Promise<void> => {
    setFailure(null);
    const attempt = await members.openItem(sub, view, entry);
    if (attempt.kind === 'refused') onRefused();
    else if (attempt.kind === 'failed') setFailure(attempt.problem.sentence);
    else setShown(attempt.value);
  };
  // One press at a time for the row and its Install button; a read that throws shows its words below.
  const { run: openIt, pending: opening, spinner: openSpinner, error: openError } = useBusyAction(open);
  return (
    <>
      <div
        className="kt-panel flex min-h-[44px] w-full min-w-0 flex-wrap items-center gap-x-xs gap-y-0.5 px-control-x py-1"
        data-shared-item-row={entry.itemId}
      >
        <button
          type="button"
          className="flex min-h-[44px] min-w-[8rem] flex-1 flex-col items-start justify-center gap-0.5 rounded-control text-left focus-visible:outline-focus focus-visible:outline-offset-focus"
          disabled={opening || needsPublisher}
          aria-busy={opening ? true : undefined}
          onClick={openIt}
          data-shared-item={entry.itemId}
        >
          <span className="break-words text-cell font-semibold text-fg">{title}</span>
          <span className="flex items-center gap-xs break-words text-meta text-muted">
            {openSpinner ? <Spinner size={14} /> : null}
            {opening ? OPENING_ITEM : needsPublisher ? `Needs ${publisherLine(sub).label}` : summary}
          </span>
        </button>
        {installed !== undefined ? (
          <InstalledControls
            members={members}
            sub={sub}
            view={view}
            entry={entry}
            installed={installed}
            {...(installHost === undefined ? {} : { installHost })}
            onRefused={onRefused}
            onChanged={onChanged}
          />
        ) : (
          <>
            <span className="shrink-0 text-meta text-muted" data-shared-item-version="">
              {offeredText(entry.version)}
            </span>
            {machines.length === 0 && choose === undefined ? null : (
              <Button
                type="button"
                size="sm"
                className="min-h-[44px] shrink-0"
                busy={openSpinner}
                busyLabel={OPENING_ITEM}
                disabled={opening || needsPublisher}
                onClick={() => void openIt()}
                aria-label={` `}
                data-shared-item-install=""
              >
                {INSTALL}
              </Button>
            )}
          </>
        )}
      </div>
      {failure === null && openError === null ? null : <FailureLine sentence={failure ?? openError ?? ''} />}
      {shown === null ? null : (
        <SharedItemSheet
          shown={shown}
          publisherLabel={sub.ownLabel}
          machines={machines}
          {...(installHost === undefined ? {} : { installHost })}
          onClose={() => {
            members.closeItem?.(sub.daemonId, view.registryId, entry.itemId);
            setShown(null);
            onChanged();
          }}
        />
      )}
    </>
  );
}
