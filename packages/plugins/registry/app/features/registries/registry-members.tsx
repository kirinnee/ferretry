/**
 * People and codes: who can read your registries, on which browsers, and the share codes you made.
 *
 * Every act here ends access, so each one says what it does BEFORE it is done (§5.5) and nothing is
 * undone silently. After an act the lists are read again from the machine, never patched by hand.
 * What a person already downloaded or installed stays with them; the confirm sentences say so.
 */

import type { RegistryMemberView, RegistryShareView, OwnedRegistry } from '../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import { CircleCheck, X } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { Button, Loading } from '@ferretry/app/ui';
import { FailureLine, SharingOffPanel } from './registry-parts.tsx';
import {
  endShare,
  listMembers,
  listShares,
  removeCodeIdentities,
  removeMemberBrowser,
  renameMember,
  revokeMember,
  takeAwayRegistry,
} from './registry-shares-api.ts';
import {
  browserLine,
  browserRemovedNote,
  CHANGE_USER_ID_CANCEL,
  CHANGE_USER_ID_INPUT_LABEL,
  CHANGE_USER_ID_LABEL,
  CHANGE_USER_ID_SAVE,
  type ConfirmWords,
  registryTakenNote,
  changeUserIdProblem,
  changeUserIdSentence,
  liveShareCount,
  MEMBERS_EMPTY,
  MEMBERS_NOTE,
  MEMBERS_TITLE,
  codeIdentitiesFailedSentence,
  codeIdentitiesRemovedNote,
  ENDING_KEEPS_NOTE,
  identitiesLine,
  identitiesOf,
  madeByCode,
  madeByLine,
  orderedShares,
  removeCodeIdentitiesConfirm,
  personFacts,
  removeBrowserConfirm,
  revokeConfirm,
  revokedNote,
  revokeLabel,
  SHARES_EMPTY,
  shareEndedNote,
  shareRow,
  sharingRefusal,
  takeAwayChoices,
  takeAwayConfirm,
  takenUserIdLine,
  userIdChangedNote,
} from './registry-sharing-model.ts';
import type { RegistryClientFactory } from './registries-api.ts';
import type { OwnerRefusal } from './registries-model.ts';

export interface RegistryMembersPanelProps {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  /** The registries on this machine, to name what each person can read. */
  readonly registries: readonly OwnedRegistry[];
  /** Omitted when the panel is a tab of its own and there is nowhere to go back to. */
  readonly onBack?: () => void;
  /** Test and harness seams. */
  readonly now?: () => number;
  readonly timeZone?: string;
  /** Opens with one confirm already showing (the harness uses this). */
  readonly initialConfirm?: Confirm | null;
}

type Read =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'ready';
      readonly members: readonly RegistryMemberView[];
      readonly shares: readonly RegistryShareView[];
    }
  | { readonly kind: 'failed'; readonly refusal: OwnerRefusal };

export type Confirm =
  | { readonly kind: 'revoke'; readonly memberId: string }
  | { readonly kind: 'browser'; readonly memberId: string; readonly keyId: string }
  | { readonly kind: 'registry'; readonly memberId: string; readonly registryId: string }
  | { readonly kind: 'rename'; readonly memberId: string };

export function RegistryMembersPanel({
  connection,
  createClient: injected,
  registries,
  onBack,
  now = Date.now,
  timeZone,
  initialConfirm = null,
}: RegistryMembersPanelProps) {
  const routed = useDaemonClient();
  const createClient: RegistryClientFactory = injected ?? routed;
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [tick, setTick] = useState(0);
  const [confirm, setConfirm] = useState<Confirm | null>(initialConfirm);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<OwnerRefusal | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);
  /** The sharing code whose identities are about to be removed, once the owner has asked. */
  const [removingAll, setRemovingAll] = useState<string | null>(null);
  /** Per sharing code, how many removals the machine last reported as unfinished: kept whatever the lists now show. */
  const [unfinished, setUnfinished] = useState<Readonly<Record<string, number>>>({});
  const reload = useCallback(() => setTick(previous => previous + 1), []);

  useEffect(() => {
    let live = true;
    // `tick` is the reload trigger: finishing an act bumps it.
    void tick;
    void (async () => {
      try {
        const client = await createClient(connection);
        const [people, codes] = await Promise.all([listMembers(client), listShares(client)]);
        if (live) setRead({ kind: 'ready', members: people.members, shares: codes.shares });
      } catch (error) {
        if (live) setRead({ kind: 'failed', refusal: sharingRefusal(error) });
      }
    })();
    return () => {
      live = false;
    };
  }, [connection, createClient, tick]);

  const act = async (work: () => Promise<string>): Promise<void> => {
    setBusy(true);
    setFailure(null);
    setNote(null);
    try {
      // `work` may set a failure of its own (a bulk act that did part of its job); it is set before the note is.
      setNote(await work());
      reload();
    } catch (error) {
      setFailure(sharingRefusal(error));
    } finally {
      setBusy(false);
      setConfirm(null);
      setRemovingAll(null);
    }
  };

  const rename = async (member: RegistryMemberView, typed: string): Promise<void> => {
    setBusy(true);
    setFailure(null);
    setNote(null);
    setTaken(null);
    try {
      const done = await renameMember(await createClient(connection), member.memberId, typed.trim());
      setNote(userIdChangedNote(member.label, done.label));
      setConfirm(null);
      reload();
    } catch (error) {
      if (error instanceof DaemonCallError && error.code === 'member_exists') setTaken(takenUserIdLine(typed.trim()));
      else {
        setFailure(sharingRefusal(error));
        setConfirm(null);
      }
    } finally {
      setBusy(false);
    }
  };

  const nowMs = now();
  const members = read.kind === 'ready' ? read.members : [];
  const shares = read.kind === 'ready' ? read.shares : [];

  return (
    <div className="flex min-w-0 flex-col gap-sm" data-registry-members="">
      {onBack === undefined ? null : (
        <div>
          <Button type="button" variant="ghost" className="kt-btn--flush-start" onClick={onBack} data-members-back="">
            Back to registries
          </Button>
        </div>
      )}
      <header className="flex min-w-0 flex-col gap-0.5">
        <h4 className="m-0 text-row font-semibold text-fg">{MEMBERS_TITLE}</h4>
        <p className="m-0 text-cell text-muted">{MEMBERS_NOTE}</p>
      </header>
      {read.kind === 'loading' ? (
        <Loading kind="bar" label="Reading people…" />
      ) : read.kind === 'failed' ? (
        read.refusal.sharingOff ? (
          <SharingOffPanel connection={connection} createClient={createClient} />
        ) : (
          <FailureLine sentence={read.refusal.sentence} again onAgain={reload} againLabel="Try again" />
        )
      ) : null}
      {failure === null ? null : failure.sharingOff ? (
        <SharingOffPanel connection={connection} createClient={createClient} />
      ) : (
        <FailureLine sentence={failure.sentence} />
      )}
      {note === null ? null : (
        <p className="m-0 flex items-start gap-2 break-words text-cell text-ok" role="status" data-members-note="">
          <CircleCheck size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span>{note}</span>
        </p>
      )}
      {read.kind !== 'ready' ? null : (
        <>
          <section className="flex min-w-0 flex-col gap-xs" aria-label="People" data-members-people="">
            <h5 className="m-0 text-cell font-semibold text-fg">People</h5>
            {members.length === 0 ? (
              <p className="m-0 text-cell text-muted" data-members-empty="">
                {MEMBERS_EMPTY}
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-xs p-0">
                {members.map(member => (
                  <MemberCard
                    key={member.memberId}
                    member={member}
                    registries={registries}
                    shares={shares}
                    nowMs={nowMs}
                    timeZone={timeZone}
                    busy={busy}
                    confirm={confirm}
                    members={members}
                    taken={taken}
                    onAsk={next => {
                      setTaken(null);
                      setConfirm(next);
                    }}
                    onCancel={() => setConfirm(null)}
                    onRename={typed => void rename(member, typed)}
                    onRevoke={() =>
                      void act(async () => {
                        const done = await revokeMember(await createClient(connection), member.memberId);
                        return revokedNote(member.label, done.keysRemoved, done.sharesEnded);
                      })
                    }
                    onRemoveBrowser={keyId =>
                      void act(async () => {
                        await removeMemberBrowser(await createClient(connection), member.memberId, keyId);
                        const name = member.keys.find(key => key.keyId === keyId)?.clientName ?? 'That browser';
                        return browserRemovedNote(member.label, name);
                      })
                    }
                    onTakeAway={registryId =>
                      void act(async () => {
                        await takeAwayRegistry(await createClient(connection), member.memberId, registryId);
                        const name = registries.find(registry => registry.id === registryId)?.name ?? 'that registry';
                        return registryTakenNote(member.label, name);
                      })
                    }
                  />
                ))}
              </ul>
            )}
          </section>
          <section className="flex min-w-0 flex-col gap-xs" aria-label="Codes" data-members-shares="">
            <h5 className="m-0 text-cell font-semibold text-fg">Codes</h5>
            {shares.length === 0 ? (
              <p className="m-0 text-cell text-muted" data-shares-empty="">
                {SHARES_EMPTY}
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0">
                {orderedShares(shares, nowMs).map(share => (
                  <ShareRowView
                    key={share.shareId}
                    share={share}
                    made={identitiesOf(share, members)}
                    nowMs={nowMs}
                    timeZone={timeZone}
                    busy={busy}
                    removingAll={removingAll === share.shareId}
                    unfinished={unfinished[share.shareId] ?? 0}
                    onAskRemoveAll={() => setRemovingAll(share.shareId)}
                    onCancelRemoveAll={() => setRemovingAll(null)}
                    onRemoveAll={() =>
                      void act(async () => {
                        // The machine finds the people (not the list this screen happened to load) and says what it did.
                        const done = await removeCodeIdentities(await createClient(connection), share.shareId);
                        setUnfinished(previous => ({ ...previous, [share.shareId]: done.failed.length }));
                        if (done.failed.length > 0)
                          setFailure({
                            sentence: codeIdentitiesFailedSentence(done.failed.length),
                            previewAgain: false,
                            sharingOff: false,
                          });
                        return codeIdentitiesRemovedNote(share.memberLabel, done.removed);
                      })
                    }
                    onEnd={() =>
                      void act(async () => {
                        await endShare(await createClient(connection), share.shareId);
                        return shareEndedNote(share.memberLabel);
                      })
                    }
                  />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function ConfirmBox({
  words,
  busy,
  onYes,
  onCancel,
}: {
  readonly words: ConfirmWords;
  readonly busy: boolean;
  readonly onYes: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <section
      className="flex min-w-0 flex-col gap-xs rounded-panel border border-err-border bg-err-bg p-panel py-2 text-err"
      role="alertdialog"
      aria-label={words.title}
      data-members-confirm=""
    >
      <p className="m-0 break-words text-cell font-semibold">{words.title}</p>
      {words.lines.map(line => (
        <p key={line} className="m-0 break-words text-cell">
          {line}
        </p>
      ))}
      <div className="flex flex-wrap gap-xs">
        <Button type="button" variant="danger" disabled={busy} onClick={onYes} data-members-confirm-yes="">
          {words.yes}
        </Button>
        <Button type="button" onClick={onCancel} data-members-confirm-no="">
          Keep it
        </Button>
      </div>
    </section>
  );
}

function MemberCard({
  member,
  registries,
  shares,
  nowMs,
  timeZone,
  busy,
  confirm,
  members,
  taken,
  onAsk,
  onCancel,
  onRename,
  onRevoke,
  onRemoveBrowser,
  onTakeAway,
}: {
  readonly member: RegistryMemberView;
  readonly registries: readonly OwnedRegistry[];
  readonly shares: readonly RegistryShareView[];
  readonly nowMs: number;
  readonly timeZone: string | undefined;
  readonly busy: boolean;
  readonly confirm: Confirm | null;
  readonly members: readonly RegistryMemberView[];
  readonly taken: string | null;
  readonly onAsk: (next: Confirm) => void;
  readonly onCancel: () => void;
  readonly onRename: (typed: string) => void;
  readonly onRevoke: () => void;
  readonly onRemoveBrowser: (keyId: string) => void;
  readonly onTakeAway: (registryId: string) => void;
}) {
  const code = madeByCode(member, shares);
  const mine = confirm !== null && confirm.memberId === member.memberId ? confirm : null;
  const readable = takeAwayChoices(member, registries);
  const browsers = (
    <ul className="m-0 flex list-none flex-col p-0" aria-label={`${member.label}’s browsers`}>
      {member.keys.map(key => (
        <li key={key.keyId} className="flex min-w-0 flex-col gap-xs py-1" data-members-browser={key.clientName}>
          <div className="flex min-w-0 items-start justify-between gap-xs">
            <p className="m-0 min-w-0 break-words text-cell text-fg">
              <span className="font-semibold">{key.clientName}</span>
              <span className="text-meta text-muted"> · {browserLine(key, nowMs, timeZone)}</span>
            </p>
            {mine?.kind === 'browser' && mine.keyId === key.keyId ? null : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`Remove ${key.clientName}`}
                onClick={() => onAsk({ kind: 'browser', memberId: member.memberId, keyId: key.keyId })}
                data-members-remove-browser={key.clientName}
              >
                Remove
              </Button>
            )}
          </div>
          {mine?.kind === 'browser' && mine.keyId === key.keyId ? (
            <ConfirmBox
              words={removeBrowserConfirm(member, key)}
              busy={busy}
              onYes={() => onRemoveBrowser(key.keyId)}
              onCancel={onCancel}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
  const taking = mine?.kind === 'registry' ? readable.find(registry => registry.id === mine.registryId) : undefined;
  return (
    <li className="kt-panel flex min-w-0 flex-col gap-xs p-control-x py-2" data-members-person={member.label}>
      <div className="flex min-w-0 items-start justify-between gap-xs">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="break-words text-ui font-semibold text-fg" data-members-user-id="">
            {member.label}
          </span>
          <span className="break-words text-meta text-muted" data-members-facts="">
            {personFacts(member, timeZone)}
          </span>
        </div>
        {mine?.kind === 'rename' ? null : (
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={busy}
            onClick={() => onAsk({ kind: 'rename', memberId: member.memberId })}
            data-members-rename={member.label}
          >
            {CHANGE_USER_ID_LABEL}
          </Button>
        )}
      </div>
      {mine?.kind === 'rename' ? (
        <RenameForm member={member} members={members} busy={busy} taken={taken} onSave={onRename} onCancel={onCancel} />
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-xs" data-members-registries="">
        <span className="text-meta text-muted">Can read</span>
        {readable.length === 0 ? <span className="text-meta text-muted">No registries</span> : null}
        {readable.map(registry => (
          <span
            key={registry.id}
            className="inline-flex min-w-0 items-center gap-0.5 rounded-control border border-border bg-surface-2 pl-2 text-meta text-fg"
          >
            <span className="break-words">{registry.name}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={`Take ${registry.name} away from ${member.label}`}
              onClick={() => onAsk({ kind: 'registry', memberId: member.memberId, registryId: registry.id })}
              data-members-take-away={registry.name}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          </span>
        ))}
      </div>
      {taking === undefined ? null : (
        <ConfirmBox
          words={takeAwayConfirm(member, taking.name)}
          busy={busy}
          onYes={() => onTakeAway(taking.id)}
          onCancel={onCancel}
        />
      )}
      {member.viaShareId === undefined ? null : (
        <span className="break-words text-meta text-muted" data-members-via="">
          {madeByLine(code)}
        </span>
      )}
      {browsers}
      {mine?.kind === 'revoke' ? (
        <ConfirmBox
          words={revokeConfirm(member, liveShareCount(member, shares, nowMs))}
          busy={busy}
          onYes={onRevoke}
          onCancel={onCancel}
        />
      ) : (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="kt-btn--flush-start text-err"
            disabled={busy}
            onClick={() => onAsk({ kind: 'revoke', memberId: member.memberId })}
            data-members-revoke={member.label}
          >
            {revokeLabel(member)}
          </Button>
        </div>
      )}
    </li>
  );
}

function RenameForm({
  member,
  members,
  busy,
  taken,
  onSave,
  onCancel,
}: {
  readonly member: RegistryMemberView;
  readonly members: readonly RegistryMemberView[];
  readonly busy: boolean;
  readonly taken: string | null;
  readonly onSave: (typed: string) => void;
  readonly onCancel: () => void;
}) {
  const field = useId();
  const [typed, setTyped] = useState('');
  const problem = changeUserIdProblem(typed, member, members);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (problem === null && !busy) onSave(typed);
  };
  return (
    <form className="flex min-w-0 flex-col gap-xs" onSubmit={submit} data-members-rename-form="">
      <label htmlFor={field} className="text-meta font-semibold text-muted">
        {CHANGE_USER_ID_INPUT_LABEL}
      </label>
      <input
        id={field}
        className="kt-input"
        value={typed}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-describedby={`${field}-says`}
        onChange={event => setTyped(event.target.value)}
        data-members-rename-input=""
      />
      <p id={`${field}-says`} className="m-0 break-words text-meta text-muted" data-members-rename-says="">
        {changeUserIdSentence(member.label, typed.trim() === '' ? 'the new ID' : typed.trim())}
      </p>
      {taken === null && (typed.trim() === '' || problem === null) ? null : (
        <p className="m-0 break-words text-meta text-err" role="alert" data-members-rename-problem="">
          {taken ?? problem}
        </p>
      )}
      <div className="flex flex-wrap gap-xs">
        <Button type="submit" variant="primary" disabled={busy || problem !== null} data-members-rename-save="">
          {CHANGE_USER_ID_SAVE}
        </Button>
        <Button type="button" onClick={onCancel} data-members-rename-cancel="">
          {CHANGE_USER_ID_CANCEL}
        </Button>
      </div>
    </form>
  );
}

function ShareRowView({
  share,
  made,
  nowMs,
  timeZone,
  busy,
  removingAll,
  unfinished,
  onAskRemoveAll,
  onCancelRemoveAll,
  onRemoveAll,
  onEnd,
}: {
  readonly share: RegistryShareView;
  /** The identities this code made: only a sharing code makes any. */
  readonly made: readonly RegistryMemberView[];
  readonly nowMs: number;
  readonly timeZone: string | undefined;
  readonly busy: boolean;
  readonly removingAll: boolean;
  /** Removals the machine said it could not finish, for this code. */
  readonly unfinished: number;
  readonly onAskRemoveAll: () => void;
  readonly onCancelRemoveAll: () => void;
  readonly onRemoveAll: () => void;
  readonly onEnd: () => void;
}) {
  const row = shareRow(share, nowMs, timeZone);
  const sharing = share.uses.kind === 'multi';
  return (
    <li
      className="flex min-w-0 flex-col gap-0.5 border-b border-border py-1 last:border-b-0"
      data-members-share={row.state}
    >
      <div className="flex min-w-0 items-start justify-between gap-xs">
        <span className="min-w-0 break-words text-cell text-fg">{row.line}</span>
        {row.canEnd ? (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onEnd} data-members-end-share="">
            End now
          </Button>
        ) : null}
      </div>
      {row.usedBy.length === 0 ? null : (
        <span className="break-words text-meta text-muted" data-members-used-by="">
          Used by {row.usedBy.join(', ')}
          {row.earlier === 0 ? '' : ` and ${String(row.earlier)} earlier`}
        </span>
      )}
      {sharing ? (
        <div className="flex min-w-0 flex-col gap-0.5" data-members-code-identities="">
          <span className="break-words text-meta text-muted">
            {made.length === 0 && unfinished > 0
              ? codeIdentitiesFailedSentence(unfinished)
              : identitiesLine(made.length)}
            {made.length === 0 ? '' : `: ${made.map(person => person.label).join(', ')}`}
          </span>
          {row.canEnd ? <span className="break-words text-meta text-muted">{ENDING_KEEPS_NOTE}</span> : null}
          {made.length === 0 && unfinished === 0 ? null : removingAll ? (
            <ConfirmBox
              words={removeCodeIdentitiesConfirm(share, made.length === 0 ? unfinished : made.length)}
              busy={busy}
              onYes={onRemoveAll}
              onCancel={onCancelRemoveAll}
            />
          ) : (
            <div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="kt-btn--flush-start min-h-[44px] text-err"
                disabled={busy}
                onClick={onAskRemoveAll}
                data-members-remove-all=""
              >
                {made.length === 0 ? `Try removing ${String(unfinished)} again…` : `Remove all ${String(made.length)}…`}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </li>
  );
}
