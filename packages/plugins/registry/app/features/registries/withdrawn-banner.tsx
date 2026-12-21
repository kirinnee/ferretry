/**
 * "‹item› was withdrawn by the publisher. It keeps working but gets no updates." on the person's OWN copy, with Remove. Remove
 * is the ordinary uninstall (one confirm, no passkey), so this only asks for it; the row that holds the confirm opens it.
 */
import { revealHidden } from '../../../contract/wire/index.ts';
import { Button } from '@ferretry/app/ui';

/** A code plugin is parked (stopped) at once when it is withdrawn, so it is not said to keep working. */
export const withdrawnBannerLine = (name: string, parked = false): string =>
  parked
    ? `${revealHidden(name)} was withdrawn by the publisher. Its code plugin is parked: it is stopped and gets no updates.`
    : `${revealHidden(name)} was withdrawn by the publisher. It keeps working but gets no updates.`;

export function WithdrawnBanner({
  name,
  parked = false,
  onRemove,
}: {
  readonly name: string;
  /** The copy carries a code plugin, which is parked. */
  readonly parked?: boolean;
  readonly onRemove: () => void;
}) {
  return (
    <div
      className="mx-xs mb-xs flex min-w-0 flex-wrap items-center gap-xs rounded-panel border border-warn-border bg-warn-bg px-control-x py-1 text-warn"
      role="status"
      data-withdrawn-banner=""
    >
      <p className="m-0 min-w-0 flex-1 break-words text-cell" data-withdrawn-banner-text="">
        {withdrawnBannerLine(name, parked)}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="min-h-[44px]"
        onClick={onRemove}
        data-withdrawn-banner-remove=""
      >
        Remove
        <span className="sr-only"> {revealHidden(name)}</span>
      </Button>
    </div>
  );
}
