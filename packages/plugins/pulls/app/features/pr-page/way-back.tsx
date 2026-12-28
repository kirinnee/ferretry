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
export function PageBack({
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

/** The first line of a page beside a chat: Back, and the whole page. */
export function SideBar({ side, children }: { readonly side: SideWay; readonly children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-md">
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
export function SideFrame({ children }: { readonly children: ReactNode }) {
  return (
    <NarrowFrame>
      <div className="grid h-full min-h-0 min-w-0 content-start gap-xs overflow-y-auto p-xs" data-pull-side="">
        {children}
      </div>
    </NarrowFrame>
  );
}
