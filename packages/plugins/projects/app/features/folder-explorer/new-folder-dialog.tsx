/**
 * "New folder" as a small window: the app's own dialog (its bottom sheet on a phone) holding one name field, Create and
 * Cancel. The daemon's own rule for a name is checked as you type (`newFolderProblem`) and its refusal, if it still refuses,
 * is shown as it worded it, under the field; the window stays and the name stays, so nothing has to be typed again.
 *
 * Enter creates. Escape closes only THIS window: it is drawn above whatever holds the explorer (New project, New ferret), and
 * the app's Escape stack gives the key to the top layer alone.
 */
import { BottomSheet, Button, Dialog, useLayoutMode } from '@ferretry/app/ui';
import { FolderPlus } from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { newFolderProblem } from './folders-api.ts';

export interface NewFolderDialogProps {
  readonly open: boolean;
  /** The folder the new one is made in, spelled as the bar shows it (`~/work`). */
  readonly parent: string;
  /** Makes the folder; answers `null` when it was made, else the daemon's sentence. */
  readonly onMake: (name: string) => Promise<string | null>;
  readonly onClose: () => void;
}

/** Above the Dialog's own z-50 and the sheet's z-40, so it stands over a window that holds the explorer. */
const ABOVE = 'z-[70]';

export function NewFolderDialog({ open, parent, onMake, onClose }: NewFolderDialogProps) {
  const phone = useLayoutMode() === 'drawer';
  const titleId = useId();
  const form = (
    <NewFolderForm
      // A reopened window starts empty.
      key={open ? 'open' : 'closed'}
      parent={parent}
      onMake={onMake}
      onClose={onClose}
    />
  );
  if (phone) {
    // Drawn in the body: inside "Choose a folder" (a sheet moved by a transform) "fixed" would mean that sheet, not the screen.
    return createPortal(
      <BottomSheet
        id="explorer-new-folder"
        open={open}
        onClose={onClose}
        labelledBy={titleId}
        closeLabel="Close New folder"
        zIndexClass={ABOVE}
      >
        <div className="grid gap-sm p-panel">
          <h2 id={titleId} className="m-0 text-title font-semibold text-fg">
            New folder
          </h2>
          {open && form}
        </div>
      </BottomSheet>,
      document.body,
    );
  }
  return (
    <Dialog open={open} onClose={onClose} title="New folder" width="26rem" zIndexClass={ABOVE}>
      {open && form}
    </Dialog>
  );
}

function NewFolderForm({ parent, onMake, onClose }: Pick<NewFolderDialogProps, 'parent' | 'onMake' | 'onClose'>) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    // After the dialog's own focus move on open, so the caret is in the field and nowhere else.
    const frame = requestAnimationFrame(() => field.current?.focus());
    field.current?.focus();
    return () => cancelAnimationFrame(frame);
  }, []);
  const problem = newFolderProblem(name) ?? refused;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    // This form is drawn in a portal, and React hands its submit on to a form AROUND the explorer (Start, Next): not this one.
    event.stopPropagation();
    if (name === '' || busy || newFolderProblem(name) !== null) return;
    setBusy(true);
    void onMake(name).then(sentence => {
      setBusy(false);
      setRefused(sentence);
      if (sentence === null) onClose();
    });
  };

  return (
    <form className="grid gap-sm" onSubmit={submit} data-explorer-new-folder="">
      <p className="m-0 text-ui text-muted">
        in <span className="mono break-all">{parent}</span>
      </p>
      <label className="sr-only" htmlFor={id}>
        New folder name
      </label>
      <input
        id={id}
        ref={field}
        className="kt-input min-h-control w-full min-w-0"
        value={name}
        placeholder="Folder name"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="done"
        disabled={busy}
        aria-invalid={problem !== null}
        aria-describedby={problem === null ? undefined : `${id}-problem`}
        onChange={event => {
          setName(event.target.value);
          setRefused(null);
        }}
      />
      {problem !== null && (
        <p id={`${id}-problem`} className="m-0 text-meta text-err" role="alert" data-explorer-new-folder-problem="">
          {problem}
        </p>
      )}
      <div className="flex items-center justify-end gap-xs">
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          disabled={name === '' || newFolderProblem(name) !== null}
          busy={busy}
          icon={<FolderPlus size={14} aria-hidden="true" />}
        >
          Create
        </Button>
      </div>
    </form>
  );
}
