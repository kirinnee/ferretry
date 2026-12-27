/**
 * (The file is named `screen.tsx` so the package's knip entry pattern for lazily loaded views covers it.)
 * The Project panel beside a ferret's chat (slot `ferret.side`, the ferret as its `subject`): the project's open pull
 * requests, and one pull request opened IN PLACE (talk, files, CI: the PR page itself, narrow). The chat stays. "Quote" on
 * anything in it goes into THIS ferret's message box. Loaded only when the panel is first drawn.
 */
import { useRouter, useScreenHref, useViewPlace } from '@ferretry/app';
import { useBackDismiss } from '@ferretry/app/ui';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { type KeyboardEvent, useCallback, useState } from 'react';
import { repoSegment } from '../../../contract/repo-segment.ts';
import type { PullsClient } from '../../lib/client.ts';
import { useFerretPull } from '../ferret-pr/use-ferret-pull.ts';
import { ProjectPulls } from '../list/project-section.tsx';
import { PullPageView } from '../pr-page/pr-page.tsx';
import { escapeClosesPr } from './escape.ts';
import { usePanelShown } from './panel-shown.ts';
import { useFerretProject } from './use-ferret-project.ts';
import { addressOfLink, setOpenPull } from './open-pr.ts';
import { useOpenPull } from './use-open-pr.ts';

/** Said when the project of the ferret could not be read and the ferret's own PR answer has no sentence of its own. */
export const PROJECT_NOT_READ = 'Could not read this ferret’s project. It is tried again.';

export const createPanel = (client: PullsClient): AppComponent<PanelProps> =>
  function ProjectSidePanel({ subject }: PanelProps) {
    const place = useViewPlace();
    const daemon = place?.daemon;
    const { navigate } = useRouter();
    const hrefOf = useScreenHref();
    const answer = useFerretPull(client, subject);
    // The ferret's PR names its project only when its folder is one repository on a branch; the folder above the repositories has the project too.
    const { project: placed, failed: placedFailed } = useFerretProject(client, subject);
    const { address: open, byPress } = useOpenPull(daemon, subject);

    const close = useCallback(() => {
      if (daemon === undefined || subject === undefined) return;
      setOpenPull(daemon, subject, undefined);
    }, [daemon, subject]);

    // Back closes a PR a press opened in this visit (one step, taken away again when the panel goes); one restored after a reload
    // adds none. Escape is heard only where the focus stands in the panel, and is marked used so nothing else takes it too.
    // Only while this panel is the one on show: behind another phone tab its step would close a PR nobody sees.
    const [frame, setFrame] = useState<HTMLElement | null>(null);
    const shown = usePanelShown(frame);
    useBackDismiss(open !== undefined && byPress && shown, close);
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
      if (open === undefined || !escapeClosesPr(event)) return;
      event.preventDefault();
      close();
    };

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
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape bubbles up from the panel's own controls; this wrapper adds no control
        <div className="h-full min-h-0 min-w-0" onKeyDown={onKeyDown} ref={setFrame}>
          <PullPageView
            address={open}
            client={client}
            daemon={daemon}
            key={`${subject}:${open.project}:${open.owner}/${open.name}#${String(open.number)}`}
            onNavigate={navigate}
            // The ferret is read at the moment of the press: this closure is rebuilt with every ferret.
            side={{ chat: { daemonId: daemon, ferretId: subject }, onBack: close, whole: whole ?? '' }}
          />
        </div>
      );
    }
    const project =
      answer !== undefined && answer.outcome !== 'unavailable'
        ? answer.project
        : placed?.outcome === 'project'
          ? placed.project
          : undefined;
    if (project === undefined)
      return (
        <p className="m-panel text-meta text-muted" data-project-side="none" role="status">
          {placed?.outcome === 'unavailable'
            ? placed.message
            : placedFailed
              ? answer?.outcome === 'unavailable'
                ? answer.message
                : PROJECT_NOT_READ
              : 'Reading this ferret’s project…'}
        </p>
      );
    return (
      <div className="min-w-0 p-xs" data-project-side="list" ref={setFrame}>
        <ProjectPulls
          reading={shown ? 'active' : 'passive'}
          client={client}
          daemon={daemon}
          onNavigate={to => {
            const address = addressOfLink(to);
            if (address === undefined) navigate(to);
            else setOpenPull(daemon, subject, address, { byPress: true });
          }}
          project={project}
        />
      </div>
    );
  };
