/**
 * (The file is named `screen.tsx` so the package's knip entry pattern for lazily loaded views covers it.)
 * The Project panel beside a ferret's chat (slot `ferret.side`, the ferret as its `subject`): the project's open pull
 * requests, and one pull request opened IN PLACE (talk, files, CI: the PR page itself, narrow). The chat stays. "Quote" on
 * anything in it goes into THIS ferret's message box. Loaded only when the panel is first drawn.
 */
import { useRouter, useScreenHref, useViewPlace } from '@ferretry/app';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef } from 'react';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullsClient } from '../../lib/client.ts';
import { useFerretPull } from '../ferret-pr/use-ferret-pull.ts';
import { ProjectPulls } from '../list/project-section.tsx';
import { PullPageView } from '../pr-page/pr-page.tsx';
import { addressOfLink, setOpenPull, useOpenPull } from './open-pr.ts';

/** The history entry a press on a PR adds, so Back closes the PR before it leaves the chat. */
const BACK_MARK = 'fyProjectSidePr';

export const createPanel = (client: PullsClient): AppComponent<PanelProps> =>
  function ProjectSidePanel({ subject }: PanelProps) {
    const place = useViewPlace();
    const daemon = place?.daemon;
    const { navigate } = useRouter();
    const hrefOf = useScreenHref();
    const answer = useFerretPull(client, subject);
    const open = useOpenPull(daemon, subject);
    const pushed = useRef(false);

    const close = useCallback(() => {
      if (daemon === undefined || subject === undefined) return;
      setOpenPull(daemon, subject, undefined);
    }, [daemon, subject]);

    // Back closes the open PR first; Escape does the same (outside a text box, where it keeps its own meaning).
    const isOpen = open !== undefined;
    useEffect(() => {
      if (!isOpen) {
        if (pushed.current && (window.history.state as Record<string, unknown> | null)?.[BACK_MARK] === true) {
          pushed.current = false;
          window.history.back();
        }
        pushed.current = false;
        return undefined;
      }
      if (!pushed.current) {
        window.history.pushState({ ...(window.history.state as object | null), [BACK_MARK]: true }, '');
        pushed.current = true;
      }
      const onPop = (): void => {
        if (!pushed.current) return;
        pushed.current = false;
        close();
      };
      const onKey = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const target = event.target instanceof HTMLElement ? event.target : null;
        if (target !== null && (target.isContentEditable || /^(input|textarea|select)$/iu.test(target.tagName))) return;
        close();
      };
      window.addEventListener('popstate', onPop);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('popstate', onPop);
        window.removeEventListener('keydown', onKey);
      };
    }, [isOpen, close]);

    if (daemon === undefined || subject === undefined)
      return (
        <p className="m-panel text-meta text-muted" role="status">
          Open a paired daemon to see this ferret’s project.
        </p>
      );
    if (open !== undefined) {
      const whole = hrefOf(daemon, 'pulls', 'pull', {
        project: open.project,
        repo: repoSegment({ owner: open.owner, name: open.name }),
        number: String(open.number),
      });
      return (
        <PullPageView
          address={open}
          client={client}
          daemon={daemon}
          key={`${subject}:${open.project}:${open.owner}/${open.name}#${String(open.number)}`}
          onNavigate={navigate}
          // The ferret is read at the moment of the press: this closure is rebuilt with every ferret.
          side={{ chat: { daemonId: daemon, ferretId: subject }, onBack: close, whole: whole ?? '' }}
        />
      );
    }
    const project = answer !== undefined && answer.outcome !== 'unavailable' ? answer.project : undefined;
    if (project === undefined)
      return (
        <p className="m-panel text-meta text-muted" data-project-side="none" role="status">
          {answer?.outcome === 'unavailable' ? answer.message : 'Reading this ferret’s project…'}
        </p>
      );
    return (
      <div className="min-w-0 p-xs" data-project-side="list">
        <ProjectPulls
          client={client}
          daemon={daemon}
          onNavigate={to => {
            const address = addressOfLink(to);
            if (address === undefined) navigate(to);
            else setOpenPull(daemon, subject, address);
          }}
          project={project}
        />
      </div>
    );
  };
