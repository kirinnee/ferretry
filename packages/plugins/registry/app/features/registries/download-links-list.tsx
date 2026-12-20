/** The owner's link ledger carries ids and counts, never addresses. Only an explicit Copy asks for one. */
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Loading, readPress } from '@ferretry/app/ui';
import type { CreatedRegistryLink, OwnedRegistryLink, OwnedRegistryLinkList } from '../../../contract/wire/index.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { DaemonConnection } from '../../lib/machine.ts';
import { secondTicker, useClock } from '../shared/use-clock.ts';
import type { RegistryClientFactory } from './registries-api.ts';
import { copyDownloadLink, endDownloadLink, listDownloadLinks } from './registry-links-api.ts';
import {
  COPY_STAYS,
  downloadLinkFailure,
  linkAudience,
  linkEnd,
  linkState,
  linkWhenEnded,
} from './download-link-model.ts';
import { FailureLine, RegistrySheet } from './registry-parts.tsx';
import { MarkedText } from './registry-review-view.tsx';
import { DownloadLinkResult, type LinkDelivery } from './download-link-result.tsx';
import { copyDownloadAddress } from './download-link-copy.ts';

const now = (): Date => new Date();
type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly list: OwnedRegistryLinkList };

export function DownloadLinksList({
  connection,
  createClient: injected,
  itemId,
  revision = 0,
  copyText,
}: Pick<LinkDelivery, 'copyText'> & {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  readonly itemId?: string;
  readonly revision?: number;
}) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const [refresh, setRefresh] = useState(0);
  const [ending, setEnding] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const lock = useRef(false);
  const readPressed = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<CreatedRegistryLink | null>(null);
  const clock = useClock(
    now,
    secondTicker,
    read.kind === 'ready' && read.list.links.some(link => link.state === 'live'),
  );
  useEffect(() => {
    void revision;
    void refresh;
    let live = true;
    const press = readPress(readPressed.current);
    readPressed.current = false;
    void (async () => {
      try {
        const list = await listDownloadLinks(await createClient(connection), itemId, press);
        if (live) setRead({ kind: 'ready', list });
      } catch (error) {
        if (live) setRead({ kind: 'failed', sentence: downloadLinkFailure(error) });
      }
    })();
    return () => {
      live = false;
    };
  }, [connection, createClient, itemId, revision, refresh]);

  const refreshPressed = (): void => {
    readPressed.current = true;
    setRefresh(n => n + 1);
  };

  const act = async (link: OwnedRegistryLink, action: 'copy' | 'end'): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    setBusy(link.linkId);
    setFailure(null);
    setNotice(null);
    setRecovery(null);
    try {
      if (action === 'copy') {
        const address = createClient(connection)
          .then(client => copyDownloadLink(client, link.linkId))
          .then(answer => answer.url);
        // No await before the clipboard call: Safari needs the write to start inside this press.
        const [answer, copied] = await Promise.allSettled([address, copyDownloadAddress(address, copyText)]);
        if (answer.status === 'rejected') throw answer.reason;
        if (copied.status === 'rejected') setRecovery({ link, url: answer.value });
        else setNotice('Link copied.');
      } else {
        await endDownloadLink(await createClient(connection), link.linkId);
        setEnding(null);
        setNotice('The link is ending. New opens stop when the store confirms it.');
      }
      setRefresh(n => n + 1);
    } catch (error) {
      setFailure(downloadLinkFailure(error));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };
  return (
    <section className="flex min-w-0 flex-col gap-xs" aria-label="Your links" data-download-links="">
      <div className="flex flex-wrap items-center gap-xs">
        <h4 className="m-0 flex-1 text-row font-semibold text-fg">Your links</h4>
        <Button type="button" size="sm" onClick={refreshPressed} disabled={busy !== null}>
          Refresh links
        </Button>
      </div>
      <p className="m-0 text-meta text-muted">{COPY_STAYS}</p>
      {read.kind === 'loading' ? (
        <Loading kind="page" label="Reading links…" />
      ) : read.kind === 'failed' ? (
        <FailureLine sentence={read.sentence} again againLabel="Try again" onAgain={refreshPressed} />
      ) : (
        <>
          {read.list.sentence === undefined ? null : (
            <p className="m-0 text-cell text-warn">
              <MarkedText text={read.list.sentence} />
            </p>
          )}
          {read.list.links.length === 0 ? (
            <p className="m-0 text-cell text-muted">No links yet. Share an item to send a copy.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-xs p-0">
              {read.list.links.map(link => {
                const state = linkState(link, clock.getTime());
                return (
                  <li
                    key={link.linkId}
                    className="kt-panel flex min-w-0 flex-col gap-xs p-panel"
                    data-download-link-row={link.linkId}
                  >
                    <div className="flex min-w-0 flex-wrap gap-xs">
                      <strong className="min-w-0 flex-1 break-words text-cell text-fg">
                        <MarkedText text={link.name} />
                      </strong>
                      <Badge tone={state === 'live' ? 'ok' : 'pend'}>
                        {state.charAt(0).toUpperCase() + state.slice(1)}
                      </Badge>
                    </div>
                    <p className="m-0 text-meta text-muted">
                      {linkAudience(link.kind)} · Version {link.version} · Opened {link.opens}{' '}
                      {link.opens === 1 ? 'time' : 'times'}
                    </p>
                    {state === 'live' || state === 'pending' || state === 'ending' ? (
                      <p className="m-0 text-meta text-muted">
                        {linkEnd(link.expiresAt)}
                        {link.installCap === undefined ? '' : ` · ${link.installCap} opens maximum`}
                      </p>
                    ) : linkWhenEnded(link) === null ? null : (
                      <p className="m-0 text-meta text-muted">{linkWhenEnded(link)}</p>
                    )}
                    {link.storeState === 'unreachable' ? (
                      <p className="m-0 text-meta text-warn">The store is offline. These counts may be out of date.</p>
                    ) : null}
                    {link.storeState === 'lapsed' ? (
                      <p className="m-0 text-meta text-warn">
                        The store let this link lapse. This machine is trying to restore it.
                      </p>
                    ) : null}
                    {state === 'live' && link.kind === 'one-time' ? (
                      <p className="m-0 text-meta text-muted">
                        Its address was shown once. To send another, make a new link.
                      </p>
                    ) : null}
                    {ending === link.linkId ? (
                      <div className="flex flex-col gap-xs" role="alertdialog" aria-label={`End link for ${link.name}`}>
                        <p className="m-0 text-cell text-fg">
                          End this link? New opens stop; copies already opened stay.
                        </p>
                        <div className="flex flex-wrap gap-xs">
                          <Button
                            type="button"
                            variant="danger"
                            disabled={busy !== null}
                            onClick={() => void act(link, 'end')}
                            data-download-end-confirm=""
                          >
                            End now
                          </Button>
                          <Button type="button" disabled={busy !== null} onClick={() => setEnding(null)}>
                            Keep link
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-xs">
                        {state === 'live' && link.kind === 'public' ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => void act(link, 'copy')}
                            data-download-list-copy=""
                          >
                            Copy link
                          </Button>
                        ) : null}
                        {state === 'live' || state === 'pending' ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => setEnding(link.linkId)}
                            data-download-end=""
                          >
                            End now…
                          </Button>
                        ) : null}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
      {failure === null ? null : <FailureLine sentence={failure} />}
      {notice === null ? null : (
        <p className="m-0 text-meta text-muted" role="status">
          {notice}
        </p>
      )}
      {recovery === null ? null : (
        <RegistrySheet
          name="copy-download-link"
          title={`Copy link for ${recovery.link.name}`}
          closeLabel="Close the copied link"
          onClose={() => setRecovery(null)}
        >
          <p className="m-0 text-cell text-fg">Press Copy once more.</p>
          <DownloadLinkResult made={recovery} copyText={copyText} />
        </RegistrySheet>
      )}
    </section>
  );
}
