/** The way back and out of a page of one thing (a pull request, a CI run, an issue): on its whole page, and beside a chat. */
import { useRouter } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import { projectPagePath } from '../../lib/paths.ts';
import { openedByLink } from '../../lib/thing.ts';
import { NarrowFrame } from '../diff/use-wide.ts';

/** Beside a chat: where Back leads, and the address of the whole page. */
export interface SideWay {
  readonly onBack: () => void;
  readonly whole: string;
}

const quiet = 'inline-flex w-fit items-center gap-xs text-meta text-muted hover:text-fg';

/** The whole page's way back: to the page whose link was pressed, else to the project. */
function PageBack({
  daemon,
  project,
  onNavigate,
}: {
  readonly daemon: string;
  readonly project: string;
  readonly onNavigate: (to: string) => void;
}) {
  const { previousPath, go } = useRouter();
  const link = previousPath !== undefined && openedByLink(globalThis.location?.search ?? '');
  return (
    <button
      className={quiet}
      data-pull-back={link ? 'link' : 'project'}
      onClick={() => (link ? go(-1) : onNavigate(projectPagePath(daemon, project)))}
      type="button"
    >
      <ArrowLeft aria-hidden="true" size={14} /> {link ? 'Back' : 'Back to project'}
    </button>
  );
}

/**
 * The first line of a page stays while the page scrolls: a link can lead far down, and the way back is still there. What scrolls must have no
 * room above it (`pt-0`), or the page shows through there, and it must not stand in a grid (its row would hold it).
 */
export const STAYS = 'sticky top-0 z-10 bg-bg py-1';
const BAR = `${STAYS} flex items-center justify-between gap-md`;

/** How wide a whole page is: 896 px, a line one can read; `wide` for what stands in two halves. */
export const pageWidth = (wide: boolean): string => (wide ? 'max-w-[1600px]' : 'max-w-4xl');

/** The first line of a whole page: Back, and what the page puts at its end. As wide as the page under it. */
export function PageBar({
  children,
  wide = false,
  ...way
}: Parameters<typeof PageBack>[0] & { readonly children?: ReactNode; readonly wide?: boolean }) {
  return (
    <div className={`mx-auto w-full ${pageWidth(wide)} ${BAR}`}>
      <PageBack {...way} />
      {children}
    </div>
  );
}

/** The first line of a page beside a chat: Back, and the whole page. */
export function SideBar({ side, children }: { readonly side: SideWay; readonly children?: ReactNode }) {
  return (
    <div className={BAR}>
      <button className={quiet} data-pull-back="list" onClick={side.onBack} type="button">
        <ArrowLeft aria-hidden="true" size={14} /> Back
      </button>
      <span className="flex items-center gap-md">
        <RouteLink className="text-meta text-muted hover:text-fg" data-pull-whole="" to={side.whole}>
          Open the whole page
        </RouteLink>
        {children}
      </span>
    </div>
  );
}

/** The box a page stands in beside a chat: narrow whatever the window is, and its own scroller. */
export function SideFrame({ bar, children }: { readonly bar: ReactNode; readonly children: ReactNode }) {
  return (
    <NarrowFrame>
      <div className="h-full min-h-0 min-w-0 overflow-y-auto p-xs pt-0" data-pull-side="">
        {bar}
        {children}
      </div>
    </NarrowFrame>
  );
}
