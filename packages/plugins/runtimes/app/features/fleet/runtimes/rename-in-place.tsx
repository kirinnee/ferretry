/**
 * A runtime's name, typed where it stands: a field over the name, Enter or Save keeps it, Escape or Cancel leaves it. Only the name
 * shown changes: running ferrets and `fy start --agent` keep the stored one.
 */

import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { type RuntimeWords, nameTaken } from '../../../../contract/index.ts';
import { Button } from '../../../ui.ts';
import type { AccountChanges } from '../shell/apply-change-panel.tsx';

export const LONGEST_NAME = 60;

export interface RenameInPlaceProps {
  /** The runtime's stored name. */
  readonly stored: string;
  readonly words: ReadonlyMap<string, RuntimeWords>;
  readonly changes: AccountChanges;
  readonly onClose: () => void;
  readonly onRenamed: () => void;
}

export function RenameInPlace({ stored, words, changes, onClose, onRenamed }: RenameInPlaceProps) {
  const now = words.get(stored)?.name ?? stored;
  // The name as it is now until the person types one.
  const [typedName, setName] = useState<string>();
  const name = typedName ?? now;
  const field = useRef<HTMLInputElement | null>(null);
  const id = useId();
  const typed = name.trim();
  const taken = nameTaken(words, typed, stored);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (typed === '' || taken) return;
    if (typed === now) return onClose();
    const result = await changes.apply({ kind: 'runtime.label', name: stored, label: typed });
    if (result.kind === 'applied') onRenamed();
  };
  return (
    <form
      className="fy-runtime-rename"
      data-runtime-rename-form={stored}
      onKeyDown={event => {
        if (event.key !== 'Escape' || changes.busy) return;
        event.stopPropagation();
        onClose();
      }}
      onSubmit={event => void save(event)}
    >
      <input
        ref={field}
        aria-describedby={taken ? `${id}-taken` : undefined}
        aria-invalid={taken}
        aria-label="Name"
        autoComplete="off"
        className="kt-input min-h-[44px] min-w-0"
        data-runtime-rename-input=""
        maxLength={LONGEST_NAME}
        onChange={event => {
          setName(event.target.value);
          changes.clear();
        }}
        value={name}
      />
      <Button
        type="submit"
        variant="primary"
        className="min-h-[44px]"
        data-runtime-rename-save=""
        disabled={typed === '' || taken || changes.busy}
      >
        {changes.busy ? 'Saving…' : 'Save'}
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="min-h-[44px]"
        data-runtime-rename-cancel=""
        disabled={changes.busy}
        onClick={onClose}
      >
        Cancel
      </Button>
      {taken ? (
        <p className="m-0 basis-full text-ui text-err" data-runtime-rename-problem="" id={`${id}-taken`} role="alert">
          {typed} is already the name of another runtime.
        </p>
      ) : null}
      {changes.refusal === null ? null : (
        <p className="m-0 basis-full text-ui text-err" data-change-refusal="" role="alert">
          {changes.refusal}
        </p>
      )}
    </form>
  );
}
