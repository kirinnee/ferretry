/**
 * What the ask page draws for a card the Requests modal answers: the daemon's own words and one button that opens the
 * modal on this ask (`openRequest`). The card itself is no longer drawn inline here: one place answers it, so a yes is
 * always given where the line "which ferret, which account, which site" is shown.
 */
import { openRequest } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';

const OPEN_REQUEST_WORDS = 'Open to answer';

export interface OpenRequestProps {
  readonly daemon: string;
  readonly ask: string;
  readonly subject: string;
  readonly why?: string | undefined;
}

export function OpenRequest({ daemon, ask, subject, why }: OpenRequestProps) {
  return (
    <section aria-label="Sign-in approval" className="kt-panel flex min-w-0 flex-col gap-2 p-panel" role="status">
      <h3 className="m-0 text-row font-semibold text-fg">{subject}</h3>
      {why === undefined ? null : <p className="m-0 text-cell leading-base text-muted">{why}</p>}
      <div className="flex">
        <Button
          className="min-h-[44px]"
          data-open-request={ask}
          onClick={() => openRequest({ daemon, ask })}
          type="button"
        >
          {OPEN_REQUEST_WORDS}
        </Button>
      </div>
    </section>
  );
}
