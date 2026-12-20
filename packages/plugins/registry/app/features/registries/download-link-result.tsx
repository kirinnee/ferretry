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
  readonly onNew: () => void;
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
      {made.link.kind === 'one-time' ? <p className="m-0 text-cell text-warn">{SHOWN_ONCE}</p> : null}
      {live ? (
        <>
          <label className="flex min-w-0 flex-col gap-xs text-meta text-muted">
            Link address
            <textarea
              className="kt-input min-w-0 font-mono"
              readOnly
              rows={3}
              value={made.url}
              autoComplete="off"
              spellCheck={false}
              data-download-address=""
            />
          </label>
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
          <div className="sticky bottom-0 flex flex-wrap gap-xs bg-surface py-xs">
            <Button type="button" onClick={() => void deliver('copy')} data-download-copy="">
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
      <div>
        <Button type="button" onClick={onNew} data-download-new="">
          Make another link
        </Button>
      </div>
    </section>
  );
}
