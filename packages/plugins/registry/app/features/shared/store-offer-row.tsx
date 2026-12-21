import type { ReactNode } from 'react';
/** The common store row used by member and guest subscriptions. */
export function StoreOfferRow({
  title,
  summary,
  onOpen,
  disabled,
  children,
  marker,
  audience = 'guest',
  busy,
}: {
  readonly title: string;
  readonly summary: ReactNode;
  readonly onOpen: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
  readonly marker?: string;
  readonly audience?: 'member' | 'guest';
  readonly busy?: boolean;
}) {
  return (
    <div
      className="kt-panel flex min-h-[44px] w-full min-w-0 flex-wrap items-center gap-x-xs gap-y-0.5 px-control-x py-1"
      data-store-offer={marker}
      data-shared-item-row={audience === 'member' ? marker : undefined}
    >
      <button
        type="button"
        className="flex min-h-[44px] min-w-[8rem] flex-1 flex-col items-start justify-center gap-0.5 rounded-control text-left focus-visible:outline-focus focus-visible:outline-offset-focus"
        onClick={onOpen}
        disabled={disabled}
        aria-busy={busy ? true : undefined}
        data-public-item={audience === 'guest' ? marker : undefined}
        data-shared-item={audience === 'member' ? marker : undefined}
      >
        <span className="break-words text-cell font-semibold text-fg">{title}</span>
        <span className="break-words text-meta text-muted">{summary}</span>
      </button>
      {children}
    </div>
  );
}
