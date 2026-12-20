/** Preview first; the owner route's carrier asks the fresh passkey only when Make is pressed. */
import { useEffect, useId, useRef, useState } from 'react';
import { Fingerprint } from 'lucide-react';
import { Button, Loading, SelectBox, readPress } from '@ferretry/app/ui';
import type {
  CreatedRegistryLink,
  RegistryLinkPreview,
  RegistryLinkPreviewRequest,
  RegistryLinkStoreStatus,
} from '../../../contract/wire/index.ts';
import type { DaemonConnection } from '../../lib/machine.ts';
import { useDaemonClient } from '../../lib/client-context.tsx';
import type { RegistryClientFactory } from './registries-api.ts';
import { readLinkStore, previewDownloadLink, makeDownloadLink } from './registry-links-api.ts';
import { FailureLine, RegistrySheet } from './registry-parts.tsx';
import { MarkedText, ReviewBody, WarningList } from './registry-review-view.tsx';
import { formatBytes } from './registry-review-model.ts';
import { DownloadLinkResult, type LinkDelivery } from './download-link-result.tsx';
import {
  capProblem,
  changeAudience,
  downloadLinkFailure,
  downloadLinkRequest,
  expiryWords,
  firstLinkDraft,
  linkAudience,
  linkExpiries,
  NEVER_WARNING,
  ONCE_READER,
  PUBLIC_READER,
} from './download-link-model.ts';

type Preview =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly sentence: string }
  | { readonly kind: 'ready'; readonly preview: RegistryLinkPreview; readonly store: RegistryLinkStoreStatus };

export function DownloadLinkSheet({
  connection,
  createClient: injected,
  selection,
  label,
  onClose,
  onChanged,
  copyText,
  shareText,
}: LinkDelivery & {
  readonly connection: DaemonConnection;
  readonly createClient?: RegistryClientFactory;
  readonly selection: RegistryLinkPreviewRequest;
  readonly label: string;
  readonly onClose: () => void;
  readonly onChanged?: () => void;
}) {
  const routed = useDaemonClient();
  const createClient = injected ?? routed;
  const [read, setRead] = useState<Preview>({ kind: 'loading' });
  const [draft, setDraft] = useState(firstLinkDraft);
  const [made, setMade] = useState<CreatedRegistryLink | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reads, setReads] = useState(0);
  const making = useRef(false);
  const readPressed = useRef(false);
  const group = useId();
  const expiryId = useId();
  const capId = useId();
  // A parent may construct `selection` on render. Its validated, credential-free fields identify the read.
  const selectionKey = JSON.stringify(selection);
  useEffect(() => {
    void reads;
    let live = true;
    const press = readPress(readPressed.current);
    readPressed.current = false;
    setRead({ kind: 'loading' });
    void (async () => {
      try {
        const client = await createClient(connection);
        const store = await readLinkStore(client, press);
        if (!store.available) {
          if (live) setRead({ kind: 'failed', sentence: 'The link store is unavailable. Try again later.' });
          return;
        }
        const preview = await previewDownloadLink(client, JSON.parse(selectionKey) as RegistryLinkPreviewRequest);
        if (live) setRead({ kind: 'ready', preview, store });
      } catch (error) {
        if (live) setRead({ kind: 'failed', sentence: downloadLinkFailure(error) });
      }
    })();
    return () => {
      live = false;
    };
  }, [connection, createClient, selectionKey, reads]);
  const problem = capProblem(draft);
  const blocked = read.kind !== 'ready' || read.preview.tooBig || read.preview.problems.length > 0;
  const make = async (): Promise<void> => {
    if (making.current || blocked || problem !== null || read.kind !== 'ready') return;
    making.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await makeDownloadLink(
        await createClient(connection),
        downloadLinkRequest(selection, read.preview, draft),
      );
      setMade(result);
      onChanged?.();
    } catch (error) {
      setFailure(downloadLinkFailure(error));
      // No retry can mint from a stale preview, including after an uncertain upload response.
      setRead({
        kind: 'failed',
        sentence: 'Check Your links before making another. Preview again when you are ready.',
      });
    } finally {
      making.current = false;
      setBusy(false);
    }
  };
  const again = (): void => {
    readPressed.current = true;
    setFailure(null);
    setMade(null);
    setReads(n => n + 1);
  };
  return (
    <RegistrySheet
      name="download-link"
      title={`Send a copy of ${label}`}
      closeLabel="Close the link sheet"
      onClose={onClose}
      footer={
        made === null && read.kind === 'ready' ? (
          <Button
            type="button"
            variant="primary"
            className="w-full sm:w-auto"
            disabled={blocked || problem !== null || busy}
            busy={busy}
            busyLabel="Making the link…"
            icon={<Fingerprint size={16} aria-hidden="true" />}
            onClick={() => void make()}
            data-download-make=""
          >
            Confirm and make link
          </Button>
        ) : undefined
      }
    >
      {made !== null ? (
        <DownloadLinkResult made={made} copyText={copyText} shareText={shareText} onNew={again} />
      ) : (
        <>
          {read.kind === 'loading' ? (
            <Loading kind="page" label="Preparing the copy…" />
          ) : read.kind === 'failed' ? (
            <FailureLine sentence={read.sentence} again onAgain={again} />
          ) : (
            <>
              <section
                className="kt-panel flex min-w-0 flex-col gap-xs p-panel"
                aria-label="What leaves this machine"
                data-download-preview=""
              >
                <h4 className="m-0 text-cell font-semibold text-fg">What leaves this machine</h4>
                <p className="m-0 text-cell text-fg">
                  <MarkedText text={read.preview.name} /> · {read.preview.itemKind} ·{' '}
                  {formatBytes(read.preview.envelopeBytes)} encrypted
                </p>
                <p className="m-0 text-meta text-muted">
                  One frozen copy. Your later edits are not shared by this link.
                </p>
                <p className="m-0 break-words text-meta text-muted">
                  Stored encrypted at {read.store.origin ?? 'the Ferretry link store'}. The store cannot read its
                  contents. Secret names are shared; secret values stay on this machine.
                </p>
                <WarningList warnings={read.preview.warnings} />
                <ReviewBody entries={read.preview.review} warnings={read.preview.warnings} audience="publisher" />
                {read.preview.tooBig ? (
                  <FailureLine sentence="This copy is too large for a link. Export it as a file instead." />
                ) : null}
                {read.preview.problems.length > 0 ? (
                  <FailureLine sentence="This source has publishing problems. Fix them before sharing this copy." />
                ) : null}
              </section>
              <fieldset className="flex min-w-0 flex-col gap-xs border-0 p-0" disabled={busy}>
                <legend className="text-meta font-semibold text-muted">Who can open it?</legend>
                {(['one-time', 'public'] as const).map(kind => (
                  <div key={kind} className="flex min-w-0 flex-col gap-xs">
                    <label className="flex min-h-[44px] items-center gap-xs text-cell text-fg">
                      <input
                        type="radio"
                        name={group}
                        checked={draft.kind === kind}
                        onChange={() => setDraft(changeAudience(draft, kind))}
                        data-download-kind={kind}
                      />
                      {linkAudience(kind)}
                    </label>
                    {draft.kind === kind ? (
                      <p className="m-0 text-cell text-muted" data-download-audience="">
                        {kind === 'one-time' ? ONCE_READER : PUBLIC_READER}
                      </p>
                    ) : null}
                  </div>
                ))}
              </fieldset>
              <label htmlFor={expiryId} className="text-meta font-semibold text-muted">
                The link works for
              </label>
              <SelectBox
                id={expiryId}
                label="The link works for"
                value={draft.expires}
                disabled={busy}
                options={linkExpiries(draft.kind).map(value => ({ value, label: expiryWords[value] }))}
                onChange={expires => setDraft({ ...draft, expires: expires as typeof draft.expires })}
              />
              {draft.expires === 'never' ? (
                <p className="m-0 text-cell text-warn" data-download-never="">
                  {NEVER_WARNING}
                </p>
              ) : null}
              {draft.kind === 'public' ? (
                <label className="flex min-w-0 flex-col gap-xs text-meta text-muted" htmlFor={capId}>
                  Maximum opens (optional)
                  <input
                    id={capId}
                    className="kt-input"
                    inputMode="numeric"
                    value={draft.cap}
                    disabled={busy}
                    onChange={event => setDraft({ ...draft, cap: event.target.value })}
                    data-download-cap=""
                  />
                </label>
              ) : null}
              {problem === null ? null : <FailureLine sentence={problem} />}
            </>
          )}
          {failure === null ? null : <FailureLine sentence={failure} />}
        </>
      )}
    </RegistrySheet>
  );
}
