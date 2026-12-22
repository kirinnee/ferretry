/**
 * Two things a person can do about a whole publisher, under its card in Subscriptions: **Remove everything from it** (every
 * item it gave them, on every machine this browser is paired with, after one confirm) and **Block this publisher** (its code
 * plugins stop at once and no new one installs). Removing is the ordinary uninstall, one install at a time, so a file the
 * person edited is left alone and named. Blocking is a configure act; the carrier asks for the passkey on its own.
 *
 * Both say they cover only the PAIRED machines and name each one they could not check. A block goes on past a machine that
 * fails, reports each machine, and can be finished (Finish blocking) without undoing the machines that already took it.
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
  actOnEach,
  BLOCK_NOTE,
  BLOCK_PUBLISHER,
  blockedLine,
  FINISH_BLOCKING,
  incompleteLine,
  type MachineOutcome,
  NOTHING_TO_REMOVE,
  outcomeLines,
  type PulledInstall,
  pulledLine,
  scopeLine,
  uncheckedLine,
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
  unchecked = [],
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
  /** The paired machines whose install records could not be read. */
  readonly unchecked?: readonly InstallMachine[];
  /** The machines' records changed: read them again. */
  readonly onChanged: () => void;
}) {
  const routed = useDaemonClient();
  const createClient = installHost?.createClient ?? routed;
  const several = machines.length > 1;
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<RemovedEverything | null>(null);
  const [blockedOn, setBlockedOn] = useState<readonly InstallMachine[]>([]);
  /**
   * Machines that took the block but could not stop every plugin (daemon id → how many). It comes from the machine's own
   * record of THIS publisher (so a reload restores it) and from a block's answer, and is dropped only when a later block or
   * unblock on that machine succeeds, or the machine no longer holds the block: a retry that fails keeps it.
   */
  const [pending, setPending] = useState<Readonly<Record<string, number>>>({});
  const [unreadable, setUnreadable] = useState<readonly InstallMachine[]>([]);
  const [outcomes, setOutcomes] = useState<{
    readonly verb: 'block' | 'unblock';
    readonly list: readonly MachineOutcome[];
  } | null>(null);

  const readBlocks = useCallback(async (): Promise<void> => {
    const answers = await Promise.all(
      machines.map(async machine => {
        try {
          const { blocked } = await listPulls(await createClient(machine.connection));
          const entry = blocked.find(candidate => candidate.publisher === publisherId);
          return { machine, read: true, blocked: entry !== undefined, incomplete: entry?.incomplete ?? 0 };
        } catch {
          return { machine, read: false, blocked: false, incomplete: 0 };
        }
      }),
    );
    setPending(previous => {
      const next = { ...previous };
      for (const answer of answers) {
        const id = answer.machine.connection.daemonId;
        if (answer.incomplete > 0) next[id] = answer.incomplete;
        else if (answer.read && !answer.blocked) delete next[id];
      }
      return next;
    });
    setBlockedOn(answers.filter(answer => answer.blocked).map(answer => answer.machine));
    setUnreadable(answers.filter(answer => !answer.read).map(answer => answer.machine));
  }, [machines, createClient, publisherId]);
  useEffect(() => {
    void readBlocks();
  }, [readBlocks]);

  const removeAll = useBusyAction(async () => {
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
  /** The machines that do not hold the block yet (one that could not be read is tried, and named if it fails). */
  const hasPending = (machine: InstallMachine): boolean => pending[machine.connection.daemonId] !== undefined;
  const notBlocked = machines.filter(machine => !blockedOn.includes(machine) || hasPending(machine));
  const fullyBlocked = blockedOn.filter(machine => !hasPending(machine));
  const pendingMachines = machines.filter(hasPending);
  const partlyBlocked = !unblocked && notBlocked.length > 0;
  const act = useBusyAction(async (verb: 'block' | 'unblock') => {
    setOutcomes(null);
    const targets = verb === 'unblock' ? blockedOn : unblocked ? machines : notBlocked;
    const list = await actOnEach(
      targets,
      async machine => {
        const client = await createClient(machine.connection);
        const answer =
          verb === 'block'
            ? await blockPublisher(client, { publisher: publisherId, name: publisherName })
            : await unblockPublisher(client, publisherId);
        return answer.incomplete ?? 0;
      },
      error => ownerRefusal(error).sentence,
    );
    // Only a machine that ANSWERED settles its own count; one that failed keeps what it had.
    setPending(previous => {
      const next = { ...previous };
      targets.forEach((machine, index) => {
        const outcome = list[index];
        if (outcome?.done !== true) return;
        const id = machine.connection.daemonId;
        if (verb === 'block' && outcome.incomplete !== undefined) next[id] = outcome.incomplete;
        else delete next[id];
      });
      return next;
    });
    setOutcomes({ verb, list });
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
      <p className="m-0 break-words text-meta text-muted" data-publisher-scope="">
        {scopeLine(machines.map(machine => machine.name))}
      </p>
      {unchecked.length === 0 ? null : (
        <p className="m-0 break-words text-meta text-warn" role="status" data-publisher-unchecked="">
          {uncheckedLine(unchecked.map(machine => machine.name))}
        </p>
      )}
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
          {fullyBlocked.length === 0 ? null : (
            <p className="m-0 break-words text-cell text-fg" role="status" data-publisher-blocked="">
              {blockedLine(
                revealHidden(label),
                fullyBlocked.map(machine => machine.name),
                several,
              )}
            </p>
          )}
          {pendingMachines.map(machine => (
            <p
              key={machine.connection.daemonId}
              className="m-0 break-words text-cell text-warn"
              role="status"
              data-publisher-block-incomplete=""
            >
              {incompleteLine(machine.name, pending[machine.connection.daemonId] ?? 0)}
            </p>
          ))}
          <p className="m-0 text-meta text-muted">{BLOCK_NOTE}</p>
          {unreadable.length === 0 || unblocked ? null : (
            <p className="m-0 break-words text-meta text-warn" data-publisher-block-unread="">
              {uncheckedLine(unreadable.map(machine => machine.name))}
            </p>
          )}
          <div className="flex flex-wrap gap-xs">
            {partlyBlocked || unblocked ? (
              <Button
                type="button"
                size="sm"
                variant={partlyBlocked ? 'outline' : 'ghost'}
                {...(partlyBlocked ? {} : { className: 'kt-btn--flush-start' })}
                busy={act.spinner}
                busyLabel="Working…"
                disabled={act.pending}
                onClick={() => void act.run('block')}
                data-publisher-block-toggle=""
              >
                {partlyBlocked ? FINISH_BLOCKING : BLOCK_PUBLISHER}
                <span className="sr-only"> {label}</span>
              </Button>
            ) : null}
            {unblocked ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                busy={act.spinner}
                busyLabel="Working…"
                disabled={act.pending}
                onClick={() => void act.run('unblock')}
                data-publisher-unblock=""
              >
                {UNBLOCK_PUBLISHER}
                <span className="sr-only"> {label}</span>
              </Button>
            )}
          </div>
          {outcomes === null ? null : (
            <ul
              className="m-0 flex list-none flex-col gap-0.5 p-0"
              role="status"
              aria-label="What happened on each machine"
              data-publisher-block-outcomes=""
            >
              {outcomeLines(outcomes.verb, outcomes.list).map((line, index) =>
                outcomes.list[index]?.incomplete !== undefined ? (
                  // A block that did not finish is the standing warning above; an unblock that did not finish says so here.
                  outcomes.verb === 'block' ? null : (
                    <li key={line} className="m-0 break-words text-cell text-warn">
                      {line}
                    </li>
                  )
                ) : outcomes.list[index]?.done === true ? (
                  <li key={line} className="m-0 break-words text-cell text-ok">
                    {line}
                  </li>
                ) : (
                  <li key={line} className="m-0 list-none">
                    <FailureLine sentence={line} />
                  </li>
                ),
              )}
            </ul>
          )}
          {act.error === null ? null : <FailureLine sentence={act.error} />}
        </div>
      )}
    </div>
  );
}
