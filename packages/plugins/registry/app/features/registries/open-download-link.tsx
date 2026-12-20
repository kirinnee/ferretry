/** Opening and delivery belong to this tab, independently of the route's component lifetime. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@ferretry/app/ui';
import { PackageOpen } from 'lucide-react';
import {
  revealHidden,
  LINK_GONE_SENTENCE,
  LINK_REVIEW_ENDED_SENTENCE,
  type RegistryInstallScope,
  type RegistryLinkOpened,
} from '../../../contract/wire/index.ts';
import type { DownloadLinkTab, DownloadTabEntry } from '../../lib/download-link-tab.ts';
import type { DownloadLinkNetwork, DownloadPeek } from '../../lib/download-link-network.ts';
import { downloadOpening, NO_DOWNLOAD_SCOPE } from '../../lib/download-opening.ts';
import type { ChooseInstall, ChosenInstall } from '../shared/shared-item-sheet.tsx';
import { SharedPage, Fingerprint } from '../shared/shared-parts.tsx';
import { FailureLine } from './registry-parts.tsx';
import { resumeDownload } from './link-open-api.ts';
import { LinkInstallSheet } from './link-install-sheet.tsx';
import { installRefusal } from './registry-install-model.ts';
export { LOST_DOWNLOAD } from '../../lib/download-opening.ts';

export interface OpenDownloadLinkProps {
  readonly invalid?: boolean;
  readonly tab: DownloadLinkTab;
  readonly network: DownloadLinkNetwork;
  readonly defaultStore: string | undefined;
  readonly pairedCount: number;
  readonly choose: ChooseInstall;
  readonly knownName: (publisher: string) => Promise<string | undefined>;
  readonly onPair: () => void;
  readonly onClose: () => void;
}
function ending(peek: DownloadPeek): string {
  const kind = peek.kind === 'one-time' ? 'Opens once.' : 'Anyone with the link can open it.';
  if (peek.expiresAt === undefined) return kind;
  const date = new Date(peek.expiresAt);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return (
    kind +
    ' Ends ' +
    (date.toDateString() === new Date().toDateString()
      ? 'today at ' + time
      : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + time) +
    '.'
  );
}
export function OpenDownloadLink({
  invalid = false,
  tab,
  network,
  defaultStore,
  pairedCount,
  choose,
  knownName,
  onPair,
  onClose,
}: OpenDownloadLinkProps) {
  const owner = downloadOpening(tab);
  const operation = useSyncExternalStore(owner.subscribe, owner.snapshot, owner.snapshot);
  const [entry, setEntry] = useState<DownloadTabEntry | undefined>(() => tab.read());
  const [peek, setPeek] = useState<DownloadPeek | null>(null);
  const [label, setLabel] = useState<string | undefined>();
  const [chosen, setChosen] = useState<ChosenInstall | null>(null);
  const [scopes, setScopes] = useState<readonly RegistryInstallScope[]>([]);
  const [resumed, setResumed] = useState<RegistryLinkOpened | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [failure, setFailure] = useState<string | null>(
    invalid ? 'This link is damaged or incomplete. Ask for a new one.' : null,
  );
  const alive = useRef(true);
  const picking = useRef(false);
  useEffect(() => {
    alive.current = true;
    const off = tab.subscribe(() => setEntry(tab.read()));
    return () => {
      alive.current = false;
      off();
    };
  }, [tab]);
  const seed = entry?.state === 'seed' ? entry.seed : undefined;
  const origin = seed?.storeOrigin ?? defaultStore;
  const readPeek = useCallback(
    (retry = false) => {
      if (seed === undefined) return;
      void knownName(seed.publisher)
        .then(name => {
          if (alive.current) setLabel(name);
        })
        .catch(() => {});
      if (origin === undefined) {
        setFailure('This app has no link store configured. Open the link in the app it was made for.');
        return;
      }
      void owner
        .peek(network, seed, origin, retry)
        .then(value => {
          if (alive.current) setPeek(value);
        })
        .catch(error => {
          if (alive.current)
            setFailure(error instanceof Error ? error.message : 'The link store could not be reached.');
        });
    },
    [seed, knownName, origin, owner, network],
  );
  // One automatic peek belongs to the arrival, including StrictMode remounts. A person may explicitly retry it.
  useEffect(() => {
    readPeek();
  }, [readPeek]);
  const pickMachine = async () => {
    if (picking.current) return;
    picking.current = true;
    setChoosing(true);
    setFailure(null);
    try {
      const answer = await choose();
      if (!alive.current || answer === undefined) return;
      if (entry?.state === 'opened' && answer.machine.connection.daemonId !== entry.daemon)
        throw Error('Choose the same machine that received this copy.');
      const allowed = await owner.ready(answer);
      if (!alive.current) return;
      setScopes(allowed);
      setChosen(answer);
      if (entry?.state === 'opened' && answer.host.createClient !== undefined) {
        const result = await resumeDownload(await answer.host.createClient(answer.machine.connection), entry.openedId);
        if (alive.current) setResumed(result);
      }
    } catch (error) {
      if (!alive.current) return;
      setChosen(null);
      const message = error instanceof Error ? error.message : '';
      const ended = entry?.state === 'opened' && installRefusal(error).previewAgain;
      if (ended) tab.clear();
      setFailure(
        ended
          ? LINK_REVIEW_ENDED_SENTENCE
          : message === NO_DOWNLOAD_SCOPE ||
              message.startsWith('Update Ferretry') ||
              message.startsWith('Choose the same')
            ? message
            : 'The machine is not ready. Connect and unlock it, then choose it again. The link has not been used.',
      );
    } finally {
      picking.current = false;
      if (alive.current) setChoosing(false);
    }
  };
  const close = () => {
    if (operation.busy) {
      onClose();
      return;
    }
    owner.clear();
    tab.clear();
    onClose();
  };
  const active = operation.opened !== null ? operation.chosen : chosen;
  const opened = operation.opened ?? resumed;
  if (opened !== null && active !== null)
    return (
      <LinkInstallSheet
        connection={active.machine.connection}
        host={active.host}
        opened={opened}
        scopes={operation.opened !== null ? operation.scopes : scopes}
        onClose={close}
      />
    );
  const problem = operation.failure ?? failure;
  const busy = operation.busy || choosing;
  if (problem === LINK_GONE_SENTENCE)
    return (
      <SharedPage title="This link no longer works">
        <div className="kt-panel flex flex-col gap-sm p-4">
          <p className="m-0 text-cell">It ended or was already used. Ask the sender for a new one.</p>
          <Button type="button" variant="ghost" className="min-h-11 self-start" onClick={close}>
            Close
          </Button>
        </div>
      </SharedPage>
    );
  return (
    <SharedPage title={entry?.state === 'opened' ? 'Your copy is ready' : 'Someone sent you a copy'}>
      <div className="kt-panel flex min-w-0 flex-col gap-sm p-4">
        <PackageOpen className="size-8 text-muted" aria-hidden="true" />
        <p className="m-0 break-words text-cell text-fg">
          {entry?.state === 'opened'
            ? 'Continue on the machine that received it. This does not open the link again.'
            : pairedCount === 0
              ? 'Pair a machine first. The link is kept in this tab and is not used up.'
              : chosen !== null
                ? 'Opens on ' + revealHidden(chosen.machine.name) + '. You review it before anything is installed.'
                : 'Choose a machine. You review the copy before anything is installed.'}
        </p>
        {peek === null ? (
          seed === undefined ? null : (
            <p className="m-0 text-cell text-muted" role="status">
              Checking the link without opening it…
            </p>
          )
        ) : (
          <p className="m-0 text-cell">{ending(peek)}</p>
        )}
        {chosen !== null && scopes.length === 1 && scopes[0] === 'project' ? (
          <p className="m-0 text-cell text-muted">
            This device may install skills in a project only. The kind is unknown until opening; an MCP setup needs
            permission to configure the machine.
          </p>
        ) : null}
        {problem === null ? null : <FailureLine sentence={problem} />}
        {seed !== undefined && problem !== null && peek === null ? (
          <Button
            type="button"
            className="min-h-11"
            onClick={() => {
              setFailure(null);
              readPeek(true);
            }}
          >
            Check link again
          </Button>
        ) : null}
        {operation.retry ? (
          <Button type="button" variant="primary" className="min-h-11" busy={busy} onClick={() => void owner.resend()}>
            Send it to the machine again
          </Button>
        ) : entry === undefined ? (
          operation.busy ? (
            <p role="status" className="m-0 text-cell text-muted">
              Opening and verifying the copy…
            </p>
          ) : problem === null ? (
            <p className="m-0 text-cell text-muted">{LINK_REVIEW_ENDED_SENTENCE}</p>
          ) : null
        ) : pairedCount === 0 ? (
          <Button
            type="button"
            variant="primary"
            className="min-h-11"
            onClick={() => {
              tab.pairing(pairedCount);
              onPair();
            }}
          >
            Pair a machine
          </Button>
        ) : chosen === null ? (
          <Button type="button" variant="primary" className="min-h-11" busy={busy} onClick={() => void pickMachine()}>
            {entry.state === 'opened' ? 'Continue review' : 'Choose a machine'}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="primary"
              className="min-h-11"
              busy={busy}
              disabled={peek === null}
              onClick={() => {
                if (seed !== undefined && origin !== undefined) {
                  setFailure(null);
                  void owner.open(chosen, seed, origin, network);
                }
              }}
            >
              Open copy
            </Button>
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void pickMachine()}>
              Choose another machine
            </Button>
          </>
        )}
        <Button type="button" variant="ghost" className="min-h-11 self-start" disabled={busy} onClick={close}>
          Close
        </Button>
        {seed === undefined ? null : (
          <div className="mt-xs flex min-w-0 flex-col gap-xs">
            {label === undefined ? null : <p className="m-0 break-words text-meta text-muted">{revealHidden(label)}</p>}
            <p className="m-0 break-all text-meta text-muted">
              Stored encrypted at {origin === undefined ? 'an unconfigured store' : new URL(origin).host}
            </p>
            <Fingerprint
              head={seed.publisher.replace(/^fy_daemon_/u, '').slice(0, 10)}
              full={seed.publisher.replace(/^fy_daemon_/u, '')}
              label="Signer"
            />
          </div>
        )}
      </div>
    </SharedPage>
  );
}
