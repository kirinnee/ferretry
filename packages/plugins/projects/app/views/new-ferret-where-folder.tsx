/**
 * "FOLDER" ON THE WORKS IN FIELD: one picker showing the folder in use. Pressing it opens a dialog (a sheet on a phone) holding
 * one-tap recent folders and the same finder project setup uses (path box, New folder, "Use this folder"). A pick only proposes
 * a folder through `onPick`; the page's start and the daemon's fence decide.
 */
import { type ReactNode, useState } from 'react';
import type { ProjectsClient } from '../lib/client.ts';
import { FolderPicker as FolderFinder } from '../features/folder-explorer/folder-picker.tsx';
import { WhereControl } from './new-ferret-where-control.tsx';
import { WhereSurface } from './new-ferret-where-surface.tsx';

/** Quick picks shown above the finder: the fastest way back to where the last ferrets worked. */
const RECENT_SHOWN = 4;

const baseName = (path: string): string => path.split('/').filter(Boolean).at(-1) ?? path;

export interface WhereFolderProps {
  readonly client: ProjectsClient;
  readonly id: string;
  readonly value: string;
  readonly recent: readonly string[];
  readonly onPick: (folder: string) => void;
  /** The way to the other way of choosing, in the line under the control. */
  readonly other: ReactNode;
}

export function WhereFolder({ client, id, value, recent, onPick, other }: WhereFolderProps) {
  const [browsing, setBrowsing] = useState(false);
  const quick = recent.slice(0, RECENT_SHOWN);
  const choose = (path: string): void => {
    onPick(path);
    setBrowsing(false);
  };
  return (
    <div data-new-ferret-where-folder="">
      <WhereControl
        detail={value === '' ? undefined : value}
        id={id}
        links={other}
        marks={{ 'data-where-browse': '' }}
        name={value === '' ? undefined : baseName(value)}
        onPress={() => setBrowsing(open => !open)}
        open={browsing}
        path={value}
        placeholder="Choose a folder"
      />
      <WhereSurface onClose={() => setBrowsing(false)} open={browsing} title="Choose a folder">
        {quick.length === 0 ? null : (
          <div className="mb-3 flex flex-wrap items-center gap-1.5" data-where-recent="">
            <span className="basis-full text-meta text-muted">Recent</span>
            {quick.map(path => (
              <button
                aria-pressed={value === path}
                className="kt-btn max-w-full aria-pressed:border-accent"
                data-where-recent-folder={path}
                key={path}
                onClick={() => choose(path)}
                title={path}
                type="button"
              >
                <span className="truncate">{baseName(path)}</span>
              </button>
            ))}
          </div>
        )}
        <FolderFinder
          chooseLabel="Use this folder"
          client={client}
          onChoose={choose}
          {...(value === '' ? {} : { startAt: value })}
        />
      </WhereSurface>
    </div>
  );
}
