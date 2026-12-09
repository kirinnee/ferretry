import { type ReactElement, useCallback, useState } from 'react';
import type { ReplaceDraftOptions } from '@ferretry/app';

/**
 * WORDS AN APP PUT IN THE BOX, AND THE LINE THAT SAYS SO. An MCP App's `ui/message` is delivered with `{ focus: false }`: the draft
 * changes and nothing else does (no focus, no caret, no mode change), because the person may be typing in the app's own frame and a
 * composer that took focus would turn the app's next Enter into a send of its words. The box shows `note` for as long as it holds
 * exactly those words; any edit, and any other delivery, ends it. It lives in memory only, so a reload keeps the draft but not the note.
 */
export interface AppDraftNote {
  /** Wraps the composer's own `replaceDraft`: a no-focus delivery is handled here, anything else clears the note and goes on to `normal`. */
  readonly around: (normal: (next: string) => void) => (next: string, options?: ReplaceDraftOptions) => void;
  /** The note line, or `null` when the box no longer holds the words it is about. */
  readonly element: ReactElement | null;
}

export function useAppDraftNote(draft: string, setDraft: (text: string) => void): AppDraftNote {
  const [applied, setApplied] = useState<{ readonly draft: string; readonly note: string } | null>(null);
  const around = useCallback(
    (normal: (next: string) => void) => (next: string, options?: ReplaceDraftOptions) => {
      if (options?.focus === false) {
        setApplied(options.note === undefined ? null : { draft: next, note: options.note });
        setDraft(next);
        return;
      }
      setApplied(null);
      normal(next);
    },
    [setDraft],
  );
  const element =
    applied === null || applied.draft !== draft ? null : (
      <p className="fy-composer-presence" data-composer-app-note="" role="status">
        {applied.note}
      </p>
    );
  return { around, element };
}
