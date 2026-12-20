/** A credential lives only in this mounted result. No anchor, title, live region, log or external QR service. */
import { Copy, Share2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@ferretry/app/ui';
import type { CreatedRegistryLink } from '../../../contract/wire/index.ts';
import { encodeQr } from '../../lib/qr.ts';
import { secondTicker, useClock } from '../shared/use-clock.ts';
import { linkAudience, linkEnd, linkState, SHOWN_ONCE } from './download-link-model.ts';
import { QrSymbol } from './qr-symbol.tsx';

const now = (): Date => new Date();
export interface LinkDelivery {
  readonly copyText?: (text: string) => Promise<void>;
  readonly shareText?: (text: string) => Promise<void>;
}
const copy = async (text: string): Promise<void> => {
  await navigator.clipboard.writeText(text);
};

export function DownloadLinkResult({
  made,
  copyText = copy,
  shareText,
  onNew,
}: LinkDelivery & {
  readonly made: CreatedRegistryLink;
  readonly onNew?: () => void;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const clock = useClock(now, secondTicker, made.link.expiresAt !== undefined);
  const live = linkState(made.link, clock.getTime()) === 'live';
  const matrix = useMemo(() => {
    try {
      return encodeQr(made.url);
    } catch {
      return null;
    }
  }, [made.url]);
  const canShare = shareText !== undefined || typeof navigator.share === 'function';
  const deliver = async (kind: 'copy' | 'share'): Promise<void> => {
    setNotice(null);
    try {
      if (kind === 'copy') await copyText(made.url);
      else if (shareText !== undefined) await shareText(made.url);
      else await navigator.share({ text: made.url });
      setNotice(kind === 'copy' ? 'Link copied.' : 'Share sheet closed.');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      setNotice(
        kind === 'copy' ? 'Could not copy. Select the address and copy it.' : 'Could not share. Copy the link instead.',
      );
    }
  };
  return (
    <section className="flex min-w-0 flex-col gap-sm" aria-label="Your new link" data-download-result="">
      <p className="m-0 text-cell text-fg">
        {linkAudience(made.link.kind)} · {linkEnd(made.link.expiresAt)}
      </p>
      {live ? (
        <>
          <div className="flex min-w-0 gap-xs">
            <Button
              type="button"
              variant="primary"
              className="min-w-0 flex-1"
              onClick={() => void deliver('copy')}
              data-download-copy=""
            >
              <Copy size={16} aria-hidden="true" />
              Copy link
            </Button>
            {canShare ? (
              <Button type="button" onClick={() => void deliver('share')} data-download-native-share="">
                <Share2 size={16} aria-hidden="true" />
                Share…
              </Button>
            ) : null}
          </div>
          {made.link.kind === 'one-time' ? <p className="m-0 text-meta text-warn">{SHOWN_ONCE}</p> : null}
          {matrix === null ? (
            <p className="m-0 text-meta text-muted">The QR could not be drawn. Copy the link instead.</p>
          ) : (
            <div className="flex justify-center" data-download-qr="">
              <QrSymbol
                matrix={matrix}
                label="QR code for this download link"
                className="h-auto w-full max-w-[240px]"
              />
            </div>
          )}
          <label className="relative flex min-h-[var(--target-floor)] min-w-0 items-center font-mono text-2xs text-muted">
            <span className="sr-only">Link address</span>
            <input
              type="text"
              readOnly
              value={made.url}
              autoComplete="off"
              spellCheck={false}
              className="peer absolute inset-0 h-full w-full min-w-0 border-0 bg-surface p-0 font-mono text-2xs text-muted opacity-0 focus:opacity-100"
              onFocus={event => event.currentTarget.select()}
              data-download-address=""
            />
            <span className="flex w-full min-w-0 whitespace-nowrap peer-focus:invisible" aria-hidden="true">
              <span className="min-w-0 truncate">{made.url.slice(0, -24)}</span>
              <span className="shrink-0">{made.url.slice(-24)}</span>
            </span>
          </label>
          {canShare ? null : (
            <p className="m-0 text-meta text-muted">This browser has no share sheet. Copy the link into a message.</p>
          )}
        </>
      ) : (
        <p className="m-0 text-cell text-muted">This link has expired. Make a new one.</p>
      )}
      {notice === null ? null : (
        <p className="m-0 text-meta text-muted" role="status">
          {notice}
        </p>
      )}
      {onNew === undefined ? null : (
        <div>
          <Button type="button" variant="ghost" onClick={onNew} data-download-new="">
            Make another link
          </Button>
        </div>
      )}
    </section>
  );
}
