/**
 * Two things a person can do about a whole publisher, under its card in Subscriptions: **Remove everything from it** (every
 * item it gave them, on every machine this browser is paired with, after one confirm) and **Block this publisher** (its code
 * plugins stop at once and no new one installs). Removing is the ordinary uninstall, one install at a time, so a file the
 * person edited is left alone and named. Blocking is a configure act; the carrier asks for the passkey on its own.
 */
import { useCallback, useEffect, useState } from 'react';
import { Button, useBusyAction } from '@ferretry/app/ui';
import { revealHidden } from '../../../contract/wire/index.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import { FailureLine } from '../registries/registry-parts.tsx';
import type { InstallHost } from '../registries/install-from-file-sheet.tsx';
import { installRefusal } from '../registries/registry-install-model.ts';
import { removeRegistryInstall } from '../registries/registry-installs-api.ts';
import { blockPublisher, listPulls, unblockPublisher } from '../registries/registry-pulls-api.ts';
import { ownerRefusal } from '../registries/registries-model.ts';
import type { InstallMachine } from './shared-item-sheet.tsx';
import {
  BLOCK_NOTE,
  BLOCK_PUBLISHER,
  blockedLine,
  NOTHING_TO_REMOVE,
  type PulledInstall,
  pulledLine,
  REMOVE_EVERYTHING,
  REMOVE_EVERYTHING_NOTE,
  removedEverythingSentence,
  type RemovedEverything,
  removeEverything,
  removeEverythingQuestion,
  UNBLOCK_PUBLISHER,
} from './publisher-pulls-model.ts';

export function PublisherPulls({
  publisherId,
  publisherName,
  label,
  machines,
  installHost,
  installs,
  onChanged,
}: {
  readonly publisherId: string;
  /** The name the publisher gave itself: what the machine remembers a block by. */
  readonly publisherName: string;
  /** The person's own name for the publisher. */
  readonly label: string;
  readonly machines: readonly InstallMachine[];
  readonly installHost?: InstallHost;
  /** Every install this publisher gave this person, on each machine. */
  readonly installs: readonly PulledInstall<InstallMachine>[];
  /** The machines' records changed: read them again. */
  readonly onChanged: () => void;
}) {
  const routed = useDaemonClient();
  const createClient = installHost?.createClient ?? routed;
  const several = machines.length > 1;
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<RemovedEverything | null>(null);
  const [blockedOn, setBlockedOn] = useState<readonly InstallMachine[]>([]);
  const [failure, setFailure] = useState<string | null>(null);

  const readBlocks = useCallback(async (): Promise<void> => {
    const answers = await Promise.all(
      machines.map(async machine => {
        try {
          const { blocked } = await listPulls(await createClient(machine.connection));
          return blocked.some(entry => entry.publisher === publisherId) ? [machine] : [];
        } catch {
          return [];
        }
      }),
    );
    setBlockedOn(answers.flat());
  }, [machines, createClient, publisherId]);
  useEffect(() => {
    void readBlocks();
  }, [readBlocks]);

  const removeAll = useBusyAction(async () => {
    setFailure(null);
    const result = await removeEverything(
      installs,
      several,
      async ({ machine, install }) =>
        await removeRegistryInstall(await createClient(machine.connection), install.target.scope, install.installId),
      error => installRefusal(error).sentence,
    );
    setDone(result);
    setConfirming(false);
    onChanged();
  });

  const unblocked = blockedOn.length === 0;
  const toggleBlock = useBusyAction(async () => {
    setFailure(null);
    const targets = unblocked ? machines : blockedOn;
    try {
      for (const machine of targets) {
        const client = await createClient(machine.connection);
        if (unblocked) await blockPublisher(client, { publisher: publisherId, name: publisherName });
        else await unblockPublisher(client, publisherId);
      }
    } catch (error) {
      setFailure(ownerRefusal(error).sentence);
    }
    await readBlocks();
    onChanged();
  });

  return (
    <div className="flex min-w-0 flex-col items-start gap-xs border-t border-border-soft pt-xs" data-publisher-pulls="">
      {installs.length === 0 && done === null ? null : confirming ? (
        <fieldset
          className="m-0 flex min-w-0 flex-col items-start gap-xs border-0 p-0"
          aria-label={removeEverythingQuestion(label, installs.length)}
          data-publisher-remove-all-confirm=""
        >
          <p className="m-0 text-cell font-semibold text-fg">{removeEverythingQuestion(label, installs.length)}</p>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="What will be removed">
            {installs.map(item => (
              <li
                key={`${item.machine.name}:${item.install.installId}`}
                className="break-words text-cell text-fg"
                data-publisher-remove-all-item={item.install.installId}
              >
                {pulledLine(item, several)}
              </li>
            ))}
          </ul>
          <p className="m-0 text-cell text-muted">{REMOVE_EVERYTHING_NOTE}</p>
          <div className="flex flex-wrap gap-xs">
            <Button
              type="button"
              variant="danger"
              busy={removeAll.spinner}
              busyLabel="Removing…"
              disabled={removeAll.pending}
              onClick={() => void removeAll.run()}
              data-publisher-remove-all-yes=""
            >
              Remove {installs.length} {installs.length === 1 ? 'item' : 'items'}
            </Button>
            <Button
              type="button"
              disabled={removeAll.pending}
              onClick={() => setConfirming(false)}
              data-publisher-remove-all-no=""
            >
              Keep them
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="kt-btn--flush-start"
          disabled={installs.length === 0}
          onClick={() => {
            setDone(null);
            setConfirming(true);
          }}
          data-publisher-remove-all=""
        >
          {REMOVE_EVERYTHING}
          <span className="sr-only"> {label}</span>
        </Button>
      )}
      {installs.length === 0 && done === null ? (
        <p className="m-0 text-meta text-muted" data-publisher-nothing="">
          {NOTHING_TO_REMOVE}
        </p>
      ) : null}
      {done === null ? null : (
        <div className="flex min-w-0 flex-col gap-0.5" role="status" data-publisher-remove-all-done="">
          <p className="m-0 text-cell text-ok">{removedEverythingSentence(label, done)}</p>
          {done.notes.map(note => (
            <p key={note} className="m-0 break-words text-meta text-muted">
              {note}
            </p>
          ))}
          {done.failures.map(sentence => (
            <FailureLine key={sentence} sentence={sentence} />
          ))}
        </div>
      )}
      {machines.length === 0 ? null : (
        <div className="flex min-w-0 flex-col items-start gap-xs" data-publisher-block="">
          {unblocked ? null : (
            <p className="m-0 break-words text-cell text-fg" role="status" data-publisher-blocked="">
              {blockedLine(
                revealHidden(label),
                blockedOn.map(machine => machine.name),
                several,
              )}
            </p>
          )}
          <p className="m-0 text-meta text-muted">{BLOCK_NOTE}</p>
          <Button
            type="button"
            size="sm"
            variant={unblocked ? 'ghost' : 'outline'}
            {...(unblocked ? { className: 'kt-btn--flush-start' } : {})}
            busy={toggleBlock.spinner}
            busyLabel="Working…"
            disabled={toggleBlock.pending}
            onClick={() => void toggleBlock.run()}
            data-publisher-block-toggle=""
          >
            {unblocked ? BLOCK_PUBLISHER : UNBLOCK_PUBLISHER}
            <span className="sr-only"> {label}</span>
          </Button>
          {failure === null && toggleBlock.error === null ? null : (
            <FailureLine sentence={failure ?? toggleBlock.error ?? ''} />
          )}
        </div>
      )}
    </div>
  );
}
