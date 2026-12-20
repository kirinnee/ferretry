/** A download is spent only by a press, after the chosen machine has answered an authenticated readiness read. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@ferretry/app/ui';
import { DaemonCallError } from '@ferretry/app';
import { PackageOpen } from 'lucide-react';
import {
  parseLinkFragment,
  revealHidden,
  LINK_GONE_SENTENCE,
  LINK_REVIEW_ENDED_SENTENCE,
  type RegistryLinkOpenRequest,
  type RegistryLinkOpened,
} from '../../../contract/wire/index.ts';
import type { DownloadLinkTab, DownloadTabEntry } from '../../lib/download-link-tab.ts';
import type { DownloadLinkNetwork, DownloadPeek } from '../../lib/download-link-network.ts';
import type { ChooseInstall, ChosenInstall } from '../shared/shared-item-sheet.tsx';
import { SharedPage, Fingerprint } from '../shared/shared-parts.tsx';
import { fingerprintStart } from './registry-review-model.ts';
import { FailureLine } from './registry-parts.tsx';
import { readyForDownload, deliverDownload, resumeDownload } from './link-open-api.ts';
import { LinkInstallSheet } from './link-install-sheet.tsx';
import { installRefusal } from './registry-install-model.ts';

export interface OpenDownloadLinkProps {
  readonly fragment?: string;
  readonly tab: DownloadLinkTab;
  readonly network: DownloadLinkNetwork;
  readonly defaultStore: string | undefined;
  readonly pairedCount: number;
  readonly choose: ChooseInstall;
  readonly knownName: (publisher: string) => Promise<string | undefined>;
  readonly onPair: () => void;
  readonly onClose: () => void;
}
export const LOST_DOWNLOAD =
  'The download did not finish. A link that opens once may already be used; ask for a new one.';

export function OpenDownloadLink({
  fragment,
  tab,
  network,
  defaultStore,
  pairedCount,
  choose,
  knownName,
  onPair,
  onClose,
}: OpenDownloadLinkProps) {
  const [entry, setEntry] = useState<DownloadTabEntry | undefined>(() => tab.read());
  const [peek, setPeek] = useState<DownloadPeek | null>(null);
  const [label, setLabel] = useState<string | undefined>();
  const [chosen, setChosen] = useState<ChosenInstall | null>(null);
  const [opened, setOpened] = useState<RegistryLinkOpened | null>(null);
  const [busy, setBusy] = useState(false);
  const [received, setReceived] = useState(fragment === undefined);
  const [failure, setFailure] = useState<string | null>(null);
  const pending = useRef<RegistryLinkOpenRequest | null>(null);
  const serial = useRef(0);
  const peekSerial = useRef(0);
  const operating = useRef(false);
  useEffect(() => tab.subscribe(() => setEntry(tab.read())), [tab]);
  useEffect(() => {
    if (fragment === undefined) return;
    ++serial.current;
    operating.current = false;
    pending.current = null;
    setBusy(false);
    setOpened(null);
    setChosen(null);
    setFailure(null);
    setPeek(null);
    setLabel(undefined);
    try {
      setEntry(tab.seed(parseLinkFragment(fragment)));
    } catch {
      tab.clear();
      setEntry(undefined);
      setFailure('This link is damaged or incomplete. Ask for a new one.');
    }
    setReceived(true);
  }, [fragment, tab]);
  useEffect(
    () => () => {
      ++serial.current;
      pending.current = null;
    },
    [],
  );
  const seed = entry?.state === 'seed' ? entry.seed : undefined;
  const origin = seed?.storeOrigin ?? defaultStore;
  const readPeek = useCallback(() => {
    if (seed === undefined) return;
    const mine = serial.current;
    const attempt = ++peekSerial.current;
    void knownName(seed.publisher)
      .then(name => {
        if (attempt === peekSerial.current && mine === serial.current) setLabel(name);
      })
      .catch(() => {});
    if (origin === undefined) {
      setFailure('This app has no link store configured. Open the link in the app it was made for.');
      return;
    }
    // This effect runs after the render naming the exact store host. It never fetches the envelope.
    void network
      .peek(seed, origin)
      .then(value => {
        if (attempt === peekSerial.current && mine === serial.current) setPeek(value);
      })
      .catch(error => {
        if (attempt === peekSerial.current && mine === serial.current)
          setFailure(error instanceof Error ? error.message : 'The link store could not be reached.');
      });
  }, [seed, origin, network, knownName]);
  useEffect(() => {
    readPeek();
    return () => {
      peekSerial.current++;
    };
  }, [readPeek]);

  const pickMachine = async (): Promise<void> => {
    if (operating.current) return;
    operating.current = true;
    setBusy(true);
    setFailure(null);
    const mine = serial.current;
    try {
      const answer = await choose();
      if (answer === undefined || mine !== serial.current) return;
      if (entry?.state === 'opened' && answer.machine.connection.daemonId !== entry.daemon) {
        setFailure('Choose the same machine that received this copy.');
        return;
      }
      const createClient = answer.host.createClient;
      if (createClient === undefined) throw Error('No client for the chosen machine.');
      const client = await createClient(answer.machine.connection);
      await readyForDownload(client);
      if (mine !== serial.current) return;
      setChosen(answer);
      if (entry?.state === 'opened') {
        const resumed = await resumeDownload(client, entry.openedId);
        if (mine === serial.current) setOpened(resumed);
      }
    } catch (error) {
      if (mine === serial.current) {
        setChosen(null);
        const ended = entry?.state === 'opened' && installRefusal(error).previewAgain;
        if (ended) {
          tab.clear();
          setEntry(undefined);
        }
        setFailure(
          ended
            ? LINK_REVIEW_ENDED_SENTENCE
            : entry?.state === 'opened'
              ? 'The machine could not be reached. Reconnect it to continue this review.'
              : 'The machine is not ready. Connect and unlock it, then choose it again. The link has not been used.',
        );
      }
    } finally {
      if (mine === serial.current) {
        operating.current = false;
        setBusy(false);
      }
    }
  };
  const send = async (machine: ChosenInstall, request: RegistryLinkOpenRequest, mine: number): Promise<void> => {
    const createClient = machine.host.createClient;
    if (createClient === undefined) throw Error('No chosen machine client.');
    const received = await deliverDownload(await createClient(machine.machine.connection), request);
    if (mine !== serial.current) return;
    pending.current = null;
    setEntry(tab.opened(machine.machine.connection.daemonId, received));
    setOpened(received);
  };
  const deliveryFailed = (error: unknown): void => {
    if (error instanceof DaemonCallError && error.code?.startsWith('registry_')) {
      pending.current = null;
      tab.clear();
      setEntry(undefined);
      const failure = installRefusal(error);
      setFailure(failure.previewAgain ? LINK_REVIEW_ENDED_SENTENCE : failure.sentence);
    } else setFailure('The copy is verified and kept on this page. Send it to the machine again.');
  };
  const open = async (): Promise<void> => {
    if (operating.current || chosen === null || seed === undefined || origin === undefined || peek === null) return;
    operating.current = true;
    setBusy(true);
    setFailure(null);
    const mine = serial.current;
    let fetching = false;
    try {
      const createClient = chosen.host.createClient;
      if (createClient === undefined) throw Error('No chosen machine client.');
      await readyForDownload(await createClient(chosen.machine.connection));
      if (mine !== serial.current) return;
      if (tab.read()?.state !== 'seed') {
        setEntry(undefined);
        setFailure('This link expired in this tab. Open the original link again.');
        return;
      }
      fetching = true;
      const bundle = await network.open(seed, origin, () => {
        if (mine === serial.current) {
          tab.clear();
          setEntry(undefined);
        }
      });
      if (mine !== serial.current) return;
      const request = { publisher: seed.publisher, bundle };
      pending.current = request;
      await send(chosen, request, mine);
    } catch (error) {
      if (mine !== serial.current) return;
      if (pending.current !== null) deliveryFailed(error);
      else if (fetching) {
        tab.clear();
        setEntry(undefined);
        const message = error instanceof Error ? error.message : '';
        setFailure(
          message === LINK_GONE_SENTENCE || message.includes('verified') || message.includes('newer Ferretry')
            ? message
            : LOST_DOWNLOAD,
        );
      } else setFailure('The machine is not ready. Connect and unlock it, then try again. The link has not been used.');
    } finally {
      if (mine === serial.current) {
        operating.current = false;
        setBusy(false);
      }
    }
  };
  const resend = async (): Promise<void> => {
    if (operating.current || pending.current === null || chosen === null) return;
    operating.current = true;
    setBusy(true);
    setFailure(null);
    const mine = serial.current;
    try {
      await send(chosen, pending.current, mine);
    } catch (error) {
      if (mine === serial.current) deliveryFailed(error);
    } finally {
      if (mine === serial.current) {
        operating.current = false;
        setBusy(false);
      }
    }
  };
  const close = () => {
    ++serial.current;
    pending.current = null;
    tab.clear();
    onClose();
  };
  if (!received)
    return (
      <SharedPage title="Opening link">
        <p role="status" className="m-0 text-cell text-muted">
          Reading the link in this tab…
        </p>
      </SharedPage>
    );
  if (opened !== null && chosen !== null)
    return (
      <LinkInstallSheet connection={chosen.machine.connection} host={chosen.host} opened={opened} onClose={close} />
    );
  if (failure === LINK_GONE_SENTENCE)
    return (
      <SharedPage title="This link no longer works">
        <FailureLine sentence={LINK_GONE_SENTENCE} />
        <Button type="button" className="min-h-11 self-start" onClick={close}>
          Close
        </Button>
      </SharedPage>
    );
  return (
    <SharedPage title={entry?.state === 'opened' ? 'Your copy is ready' : 'Someone sent you a copy'}>
      <div className="kt-panel flex min-w-0 flex-col gap-sm p-4">
        <PackageOpen className="size-8 text-muted" aria-hidden="true" />
        {seed === undefined ? null : (
          <>
            {label === undefined ? null : (
              <p className="m-0 break-words text-row font-semibold">{revealHidden(label)}</p>
            )}
            <Fingerprint
              head={fingerprintStart(seed.publisher)}
              full={seed.publisher}
              label="Fingerprint in the link"
            />
            <p className="m-0 break-all text-cell text-muted">
              Stored encrypted at {origin === undefined ? 'an unconfigured store' : new URL(origin).host}.
            </p>
            {peek === null ? (
              <p className="m-0 text-cell text-muted" role="status">
                Checking the link without opening it…
              </p>
            ) : (
              <>
                <p className="m-0 text-cell font-semibold">
                  {peek.kind === 'one-time' ? 'Opens once' : 'Anyone with the link'}
                </p>
                {peek.expiresAt === undefined ? null : (
                  <p className="m-0 text-cell text-muted">
                    The store says it ends {new Date(peek.expiresAt).toLocaleString()}.
                  </p>
                )}
                {peek.kind === 'one-time' ? <p className="m-0 text-cell text-warn">Opening uses it up.</p> : null}
              </>
            )}
            <p className="m-0 text-cell text-muted">The name, the files and the signature show after you open it.</p>
          </>
        )}
        {entry?.state === 'opened' ? (
          <p className="m-0 text-cell text-muted">
            Continue on the machine that received it. This does not open the link again.
          </p>
        ) : null}
        {failure === null ? null : <FailureLine sentence={failure} />}
        {seed !== undefined && failure !== null && peek === null ? (
          <Button
            type="button"
            className="min-h-11"
            onClick={() => {
              setFailure(null);
              readPeek();
            }}
          >
            Check link again
          </Button>
        ) : null}
        {pending.current !== null ? (
          <Button type="button" variant="primary" className="min-h-11" busy={busy} onClick={() => void resend()}>
            Send it to the machine again
          </Button>
        ) : entry === undefined ? (
          busy ? (
            <p role="status" className="m-0 text-cell text-muted">
              Opening and verifying the copy…
            </p>
          ) : failure === null ? (
            <p className="m-0 text-cell text-muted">{LINK_REVIEW_ENDED_SENTENCE}</p>
          ) : null
        ) : pairedCount === 0 ? (
          <>
            <p className="m-0 text-cell text-muted">
              Pair a machine first. The link is kept in this tab and is not used up.
            </p>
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
          </>
        ) : chosen === null ? (
          <Button type="button" variant="primary" className="min-h-11" busy={busy} onClick={() => void pickMachine()}>
            {entry.state === 'opened' ? 'Continue review' : 'Choose a machine'}
          </Button>
        ) : (
          <>
            <p className="m-0 break-words text-cell text-muted">
              Ready on {revealHidden(chosen.machine.name)}. Nothing is installed until you review and confirm.
            </p>
            <Button
              type="button"
              variant="primary"
              className="min-h-11"
              busy={busy}
              disabled={peek === null}
              onClick={() => void open()}
            >
              Open copy
            </Button>
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void pickMachine()}>
              Choose another machine
            </Button>
          </>
        )}
      </div>
      <Button type="button" className="min-h-11 self-start" disabled={busy} onClick={close}>
        Close
      </Button>
    </SharedPage>
  );
}
