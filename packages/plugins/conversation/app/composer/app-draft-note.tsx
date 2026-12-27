import { type ReactElement, useCallback, useRef, useState } from 'react';
import { Button, type ReplaceDraftOptions } from '@ferretry/app';

/** What the fields of the item over the box hold: nothing, only what an earlier round left in them, or something filled in now. */
export type FormFields = 'empty' | 'before' | 'filled';

/**
 * WORDS AN APP PUT IN THE BOX, AND THE LINE THAT SAYS SO. An MCP App's `ui/message` is delivered with `{ focus: false }`: the draft
 * changes and nothing else does (no focus, no caret, no mode change), because the person may be typing in the app's own frame and a
 * composer that took focus would turn the app's next Enter into a send of its words. The box shows `note` for as long as it holds
 * exactly those words; any edit, and any other delivery, ends it. It lives in memory only, so a reload keeps the draft but not the
 * note; who put the words there may say it again by the same delivery (the agenda does, `before` being what stood there then).
 */
export interface AppDraftNote {
  /** Wraps the composer's own `replaceDraft`: a no-focus delivery is handled here, anything else clears the note and goes on to `normal`. */
  readonly around: (normal: (next: string) => void) => (next: string, options?: ReplaceDraftOptions) => void;
  /** The note line, or `null` when the box no longer holds the words it is about. */
  readonly element: ReactElement | null;
}

export function useAppDraftNote(draft: string, setDraft: (text: string) => void): AppDraftNote {
  const [applied, setApplied] = useState<{
    readonly draft: string;
    readonly note: string;
    readonly takeOut?: { readonly label: string; readonly before: string };
  } | null>(null);
  const draftNow = useRef(draft);
  draftNow.current = draft;
  const around = useCallback(
    (normal: (next: string) => void) => (next: string, options?: ReplaceDraftOptions) => {
      if (options?.focus === false) {
        setApplied(
          options.note === undefined
            ? null
            : {
                draft: next,
                note: options.note,
                ...(options.takeOut === undefined
                  ? {}
                  : { takeOut: { label: options.takeOut, before: options.before ?? draftNow.current } }),
              },
        );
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
        {applied.takeOut === undefined ? null : (
          <>
            {' '}
            <Button
              data-composer-take-out=""
              onClick={() => {
                setApplied(null);
                setDraft(applied.takeOut?.before ?? '');
              }}
              size="sm"
              type="button"
              variant="quiet"
            >
              {applied.takeOut.label}
            </Button>
          </>
        )}
      </p>
    );
  return { around, element };
}
