import { browserClipboardWriter, CopyButton } from '@ferretry/app/ui';
import { MoreHorizontal } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { projectLanesPath, projectSettingsScreenPath } from '../../lib/paths.ts';
import { HeaderFacts } from './header-facts.tsx';

/**
 * THE THREE DOTS OF A PROJECT'S HEAD (J1, UI pass 26 Dec 2026): everything the head used to draw in extra lines now waits behind one
 * button so the first card starts under ONE line. What went in: the +handle with its copy button, the account / repositories / age
 * line, Settings and Edit lanes. All of it stays a real control or fact with the same marks (`data-project-handle`,
 * `data-project-settings-link`, ...): the panel is always in the page and only hidden while closed, so nothing a person could do before
 * is gone, and a press on the dots shows it. Escape and a press outside close it, and focus goes back to the dots.
 */
export function ProjectMore({
  daemon,
  project,
  boardOffered,
  onNavigate,
  target,
}: {
  readonly daemon: string;
  readonly project: ProjectInfo;
  readonly boardOffered: boolean;
  readonly onNavigate: (to: string) => void;
  /** The button's height and width in px: the same as Start's beside it. */
  readonly target: number;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    const onDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && root.current?.contains(event.target) !== true) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);
  return (
    <div className="relative" ref={root}>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        aria-label="More about this project"
        className="kt-btn kt-btn--sm justify-center"
        data-project-more=""
        ref={trigger}
        style={{ height: target, minWidth: target }}
        type="button"
        onClick={() => setOpen(value => !value)}
      >
        <MoreHorizontal size={16} aria-hidden="true" />
      </button>
      <div
        className="kt-panel absolute right-0 top-full z-20 mt-xs grid w-[min(360px,86vw)] min-w-0 gap-sm p-panel"
        data-project-more-panel=""
        hidden={!open}
        // `hidden` alone loses to `.grid` (same weight, later), so the closed panel stood over the board: say it inline too.
        style={open ? undefined : { display: 'none' }}
        id={panelId}
      >
        {project.handle === undefined ? null : (
          // The mark to paste into any message, written out and with a copy right beside it: copying needs no chat to be open.
          <div className="flex min-w-0 items-center gap-xs text-meta text-muted">
            <span className="min-w-0 font-mono [overflow-wrap:anywhere]" data-project-handle={project.handle}>
              +{project.handle}
            </span>
            <CopyButton
              label={`Copy +${project.handle}`}
              text={`+${project.handle}`}
              touch
              write={browserClipboardWriter()}
            />
          </div>
        )}
        <HeaderFacts project={project} />
        <div className="flex min-w-0 flex-wrap gap-sm">
          <button
            className="kt-btn kt-btn--sm"
            type="button"
            data-project-settings-link={project.id}
            onClick={() => onNavigate(projectSettingsScreenPath(daemon, project.id))}
          >
            Settings
          </button>
          {boardOffered && (
            <button
              className="kt-btn kt-btn--sm"
              type="button"
              data-project-lanes-link={project.id}
              onClick={() => onNavigate(projectLanesPath(daemon, project.id))}
            >
              Edit lanes
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
