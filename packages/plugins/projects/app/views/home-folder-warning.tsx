/**
 * THE HOME-FOLDER CHOICE. A project that IS the home folder (or one above it) lets every ferret and every paired device see
 * names across all of it, so the daemon refuses it until a person says so (`home_folder`). This is the one place that says
 * it, with the safe choice first: pick a folder inside, or use the home folder anyway.
 *
 * It is also shown on a project page that already is the home folder (no migration: it is read from the path).
 */
import { TriangleAlert } from 'lucide-react';
import { HOME_FOLDER_WARNING } from '../../contract/index.ts';

export interface HomeFolderWarningProps {
  /** "Pick a folder inside": the default, safe choice. Absent on a page where the project already exists. */
  readonly onPickInside?: () => void;
  /** "Use my home folder anyway": sends the registration again with the person's confirmation. Absent when nothing is being registered. */
  readonly onUseAnyway?: () => void;
  readonly busy?: boolean;
}

export function HomeFolderWarning({ onPickInside, onUseAnyway, busy = false }: HomeFolderWarningProps) {
  return (
    <div className="grid gap-xs" role="alert" data-home-folder-warning="">
      <p className="m-0 flex items-start gap-xs text-meta leading-base text-warn">
        <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
        <span>{HOME_FOLDER_WARNING}</span>
      </p>
      {(onPickInside !== undefined || onUseAnyway !== undefined) && (
        <div className="flex flex-wrap items-center gap-sm">
          {onPickInside !== undefined && (
            <button
              type="button"
              className="kt-btn min-h-control"
              data-variant="primary"
              data-home-pick-inside=""
              disabled={busy}
              onClick={onPickInside}
            >
              Pick a folder inside
            </button>
          )}
          {onUseAnyway !== undefined && (
            <button
              type="button"
              className="kt-btn min-h-control"
              data-home-use-anyway=""
              disabled={busy}
              onClick={onUseAnyway}
            >
              Use my home folder anyway
            </button>
          )}
        </div>
      )}
    </div>
  );
}
