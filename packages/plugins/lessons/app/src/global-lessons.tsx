/**
 * SETTINGS › LESSONS › Global lessons: the document every ferret reads at its next launch, shown whole and editable.
 * Today it is a file the owner opens in any editor; here it is the Lessons plugin's own state, so this is where an
 * applied Global lesson is reworded or removed. A save names the etag the owner read, so a write never lands over a
 * change the owner has not seen (`409 apply_conflict`, then the new text is shown).
 */

import { useState } from 'react';
import { SettingGroup, useAction, useRead } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { Save } from 'lucide-react';
import type { LessonsGlobalDocument } from '../../contract/index.ts';
import { type LessonsConnection, lessonsErrorMessage } from './api.ts';

export function GlobalLessonsEditor({ connection: { api } }: { readonly connection: LessonsConnection }) {
  const { value: document, error: unread, set } = useRead(call => api.global(call), [api]);
  /** What the owner typed; `undefined` shows the document itself. */
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const draft = typed ?? document?.text ?? '';
  const save = useAction(async (text: string, etag: string) => {
    setSaved(false);
    const show = (next: LessonsGlobalDocument) => {
      set(() => next);
      setTyped(undefined);
    };
    try {
      show(await api.writeGlobal({ body: { text, etag } }));
      setSaved(true);
    } catch (reason) {
      // The document moved, or the write was refused: show what is there now. Unread, what the owner typed stays.
      await api.global().then(show, () => undefined);
      throw reason;
    }
  });
  const problem = save.error ?? unread;

  return (
    <div className="min-w-0" data-global-lessons="">
      <SettingGroup label="Global lessons">
        <li className="flex min-w-0 flex-col gap-2 py-3 pl-panel pr-1">
          <p className="m-0 text-meta leading-base text-muted">
            Every ferret reads these rules at its next launch. Reword a rule or delete its line to change or remove an
            applied Global lesson.
          </p>
          <textarea
            aria-label="Global lessons"
            rows={8}
            className="min-h-[160px] w-full rounded-control border border-border bg-surface-2 p-2 font-mono text-meta"
            disabled={document === undefined || save.busy}
            value={draft}
            onChange={event => {
              setTyped(event.target.value);
              setSaved(false);
            }}
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              busy={save.busy}
              busyLabel="Saving…"
              icon={<Save size={16} aria-hidden="true" />}
              disabled={document === undefined || draft === document.text}
              onClick={() => document !== undefined && void save.run(draft, document.etag)}
            >
              Save
            </Button>
            {saved && (
              <span role="status" className="text-meta text-muted">
                Saved. New ferrets read it at their next launch.
              </span>
            )}
          </div>
          {problem !== undefined && (
            <p role="alert" className="m-0 text-meta text-err">
              {lessonsErrorMessage(problem)}
            </p>
          )}
        </li>
      </SettingGroup>
    </div>
  );
}
