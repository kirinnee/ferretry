/**
 * THE REMOVE BODY (settings only): forgets the project, and takes its worktrees with it unless the person says to keep them.
 * It is the one destructive act on the screen, so it shows what would be lost BEFORE it asks: how many worktrees go, which of
 * them hold unpushed commits or uncommitted files (each with its own tick to agree to lose it), and who must be stopped first.
 * It always says what stays: the folder and its files are never touched. The act itself is the screen's (`onRemove`); this
 * body is the preview, the ask and the wait.
 */
import { Button, useHeldLoading } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { ProjectRemovalPreview, RemoveProjectRequest, RemovalWorktree } from '../../../../contract/index.ts';
import { reasonOf } from '../../../lib/client.ts';
import {
  type AcceptedLosses,
  blockersOf,
  confirmLabel,
  deletingLine,
  going,
  hasUnpushed,
  headline,
  labelOf,
  lossLine,
  NOTHING_ACCEPTED,
  readiness,
  type RemoveChoice,
  requestOf,
  staying,
} from '../remove-model.ts';
import type { SaveState } from '../section-panel.tsx';

export interface RemoveSectionProps {
  readonly name: string;
  readonly state: SaveState;
  /** Reads what deleting would do to the worktrees. Asked when the person opens the ask, never before. */
  readonly loadPreview: () => Promise<ProjectRemovalPreview>;
  readonly onRemove: (request: RemoveProjectRequest) => void;
}

type Preview =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly preview: ProjectRemovalPreview }
  | { readonly phase: 'failed'; readonly message: string };

const toggled = (set: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> => {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

function WorktreeRow({
  worktree,
  accepted,
  onAccept,
}: {
  readonly worktree: RemovalWorktree;
  readonly accepted: AcceptedLosses;
  readonly onAccept: (loss: 'unpushed' | 'dirty', id: string, on: boolean) => void;
}) {
  const unpushed =
    worktree.unpushed.commits === undefined
      ? 'its unpushed commits'
      : `${worktree.unpushed.commits} unpushed ${worktree.unpushed.commits === 1 ? 'commit' : 'commits'}`;
  return (
    <li className="grid min-w-0 gap-xs" data-removal-worktree={worktree.id}>
      <span className="min-w-0 break-words font-medium">{labelOf(worktree)}</span>
      <span className="mono min-w-0 break-all text-meta text-muted" data-removal-path="">
        {worktree.id}
      </span>
      {hasUnpushed(worktree) ? (
        <label className="flex items-start gap-xs text-ui">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-accent"
            checked={accepted.unpushed.has(worktree.id)}
            onChange={event => onAccept('unpushed', worktree.id, event.target.checked)}
            data-accept-unpushed={worktree.id}
          />
          <span>
            Lose {unpushed}
            {worktree.unpushed.state === 'unknown' ? ' (Git could not say)' : ''}
            {worktree.remoteBranch === 'no' ? '. No branch on the remote holds them.' : ''}
          </span>
        </label>
      ) : null}
      {worktree.dirty.length > 0 ? (
        <label className="flex items-start gap-xs text-ui">
          <input
            type="checkbox"
            className="mt-0.5 size-4 accent-accent"
            checked={accepted.dirty.has(worktree.id)}
            onChange={event => onAccept('dirty', worktree.id, event.target.checked)}
            data-accept-dirty={worktree.id}
          />
          <span>Lose its uncommitted files ({worktree.dirty.join(', ')})</span>
        </label>
      ) : null}
    </li>
  );
}

export function RemoveSection({ name, state, loadPreview, onRemove }: RemoveSectionProps) {
  const [asking, setAsking] = useState(false);
  const [preview, setPreview] = useState<Preview>({ phase: 'loading' });
  const [choice, setChoice] = useState<RemoveChoice>('remove');
  const [accepted, setAccepted] = useState<AcceptedLosses>(NOTHING_ACCEPTED);
  const removing = state.phase === 'saving';
  const shown = useHeldLoading(removing);

  const ask = (): void => {
    setAsking(true);
    setPreview({ phase: 'loading' });
    setChoice('remove');
    setAccepted(NOTHING_ACCEPTED);
    loadPreview().then(
      read => setPreview({ phase: 'ready', preview: read }),
      (cause: unknown) => setPreview({ phase: 'failed', message: reasonOf(cause) }),
    );
  };

  const read = preview.phase === 'ready' ? preview.preview : undefined;
  // A preview that could not be read leaves one honest choice: forget the project and touch no worktree.
  const effective: RemoveChoice = preview.phase === 'failed' ? 'keep' : choice;
  const ready = readiness(read, effective, accepted);
  const taking = read === undefined ? [] : going(read);
  const staysPut = read === undefined ? [] : staying(read);
  const blockers = read === undefined || effective === 'keep' ? [] : blockersOf(read);
  const loss = read === undefined || effective === 'keep' ? undefined : lossLine(read);

  return (
    <div className="grid min-w-0 gap-sm [overflow-wrap:anywhere]" data-settings-remove="">
      <p className="m-0 text-ui text-muted">
        Ferretry forgets {name} and its settings. The folder and everything in it stay exactly where they are.
      </p>
      {asking || removing ? (
        <div className="grid min-w-0 gap-sm" data-remove-panel="">
          {preview.phase === 'loading' ? (
            <p className="m-0 text-ui text-muted" role="status" data-remove-checking="">
              Checking its worktrees…
            </p>
          ) : null}
          {preview.phase === 'failed' ? (
            <p
              className="m-0 flex min-w-0 items-start gap-xs break-words text-meta text-warn"
              role="alert"
              data-remove-preview-error=""
            >
              <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
              <span className="min-w-0 break-words">
                Could not check its worktrees: {preview.message}. You can still forget the project and leave them.
              </span>
            </p>
          ) : null}
          {read !== undefined ? (
            <div className="grid min-w-0 gap-sm" data-remove-preview="">
              <p className="m-0 text-ui font-medium" data-remove-headline="">
                {headline(read)}
              </p>
              {loss !== undefined ? (
                <p className="m-0 text-ui text-warn" data-remove-loss="">
                  {loss}
                </p>
              ) : null}
              {taking.length > 0 || read.unreadable.length > 0 ? (
                <fieldset className="m-0 grid min-w-0 gap-xs border-0 p-0" disabled={removing}>
                  <legend className="sr-only">What to do with the worktrees</legend>
                  <label className="flex items-start gap-xs text-ui">
                    <input
                      type="radio"
                      name="remove-worktrees"
                      className="mt-0.5 size-4 accent-accent"
                      checked={choice === 'remove'}
                      onChange={() => setChoice('remove')}
                      data-remove-choice="remove"
                    />
                    <span>Delete the worktrees too</span>
                  </label>
                  <label className="flex items-start gap-xs text-ui">
                    <input
                      type="radio"
                      name="remove-worktrees"
                      className="mt-0.5 size-4 accent-accent"
                      checked={choice === 'keep'}
                      onChange={() => setChoice('keep')}
                      data-remove-choice="keep"
                    />
                    <span>Keep them where they are</span>
                  </label>
                </fieldset>
              ) : null}
              {effective === 'remove' && taking.length > 0 ? (
                <ul className="m-0 grid min-w-0 list-none gap-sm p-0" data-remove-worktrees="">
                  {taking.map(worktree => (
                    <WorktreeRow
                      key={worktree.id}
                      worktree={worktree}
                      accepted={accepted}
                      onAccept={(kind, id, on) =>
                        setAccepted(before => ({
                          ...before,
                          [kind]: toggled(before[kind], id, on),
                        }))
                      }
                    />
                  ))}
                </ul>
              ) : null}
              {staysPut.length > 0 ? (
                <ul className="m-0 grid min-w-0 list-none gap-xs p-0 text-meta text-muted" data-remove-stays="">
                  {staysPut.map(worktree => (
                    <li key={worktree.id} className="min-w-0">
                      <span className="mono break-all">{worktree.id}</span> stays. {worktree.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
              {blockers.length > 0 ? (
                <ul className="m-0 grid list-none gap-xs p-0 text-meta text-err" role="alert" data-remove-blockers="">
                  {blockers.map(blocker => (
                    <li key={blocker} className="flex items-start gap-xs">
                      <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
                      {blocker}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {removing && effective === 'remove' && taking.length > 0 ? (
            <p className="m-0 text-ui text-muted" role="status" data-remove-progress="">
              {deletingLine(taking.length)}
            </p>
          ) : null}
          {!ready.ok && read !== undefined && blockers.length === 0 ? (
            <p className="m-0 text-meta text-muted" data-remove-missing="">
              {ready.missing}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-sm">
            <Button
              variant="destructive"
              className="min-h-control"
              busy={removing}
              disabled={preview.phase === 'loading' || !ready.ok}
              onClick={() => onRemove(requestOf(read, effective, accepted))}
              aria-label={confirmLabel(name, read, effective)}
              data-remove-confirm=""
            >
              {shown ? 'Removing…' : confirmLabel(name, read, effective)}
            </Button>
            <Button
              variant="quiet"
              className="min-h-control"
              disabled={removing}
              onClick={() => setAsking(false)}
              data-remove-cancel=""
            >
              Keep it
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="destructive-quiet"
          className="min-h-control justify-self-start"
          onClick={ask}
          data-remove-ask=""
        >
          Remove project…
        </Button>
      )}
      {state.phase === 'failed' ? (
        <p
          className="m-0 flex min-w-0 items-start gap-xs break-words text-meta text-err"
          role="alert"
          data-remove-error=""
        >
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          <span className="min-w-0 break-words">This daemon refused it: {state.message}</span>
        </p>
      ) : null}
    </div>
  );
}
