/**
 * SETTINGS › WRITING: the one prompt every ferret follows for titles, tasks, agendas and topic pages, shown whole and
 * editable. The file `writing.yaml` is the source of truth; a save names the etag the owner read, so it never lands over
 * a change they have not seen (`409`, then the new text is shown). A new ferret reads the saved prompt at its launch.
 */
import { SettingGroup } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { RotateCcw, Save } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { WritingDocument } from '../contract/index.ts';
import { fetchWriting, putWriting, type WritingConnection, writingErrorMessage } from './api.ts';

export function WritingSettings({ connection }: { readonly connection: WritingConnection }) {
  const [document, setDocument] = useState<WritingDocument | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const show = useCallback((next: WritingDocument) => {
    setDocument(next);
    setDraft(next.text);
  }, []);

  useEffect(() => {
    let current = true;
    fetchWriting(connection).then(
      next => {
        if (current) show(next);
      },
      (reason: unknown) => {
        if (current) setError(writingErrorMessage(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [connection, show]);

  const save = async (text: string) => {
    if (document === null) return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      show(await putWriting(connection, text, document.etag));
      setSaved(true);
    } catch (reason) {
      setError(writingErrorMessage(reason));
      // The file moved, or the save was refused: show what is there now.
      await fetchWriting(connection).then(show, () => undefined);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-w-0" data-writing-prompt="">
      <SettingGroup label="Writing prompt">
        <li className="flex min-w-0 flex-col gap-2 py-3 pl-panel pr-1">
          <p className="m-0 text-meta leading-base text-muted">
            Every ferret follows this when it writes a task title or spec, an agenda ask, a topic page or any title. It
            is Durian Markdown.{' '}
            {document?.isDefault === true ? 'This is the built-in prompt.' : 'This is your own prompt.'}
          </p>
          <textarea
            aria-label="Writing prompt"
            rows={16}
            className="min-h-[280px] w-full rounded-control border border-border bg-surface-2 p-2 font-mono text-meta"
            disabled={document === null || saving}
            value={draft}
            onChange={event => {
              setDraft(event.target.value);
              setSaved(false);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              busy={saving}
              busyLabel="Saving…"
              icon={<Save size={16} aria-hidden="true" />}
              disabled={document === null || draft === document.text}
              onClick={() => void save(draft)}
            >
              Save
            </Button>
            <Button
              type="button"
              icon={<RotateCcw size={16} aria-hidden="true" />}
              disabled={document === null || saving || document.isDefault}
              onClick={() => void save('')}
            >
              Use the built-in prompt
            </Button>
            {saved && (
              <span role="status" className="text-meta text-muted">
                Saved. New ferrets follow it.
              </span>
            )}
          </div>
          {document !== null && document.problems.length > 0 && (
            <p role="alert" className="m-0 text-meta text-err">
              writing.yaml has a problem, so the last good version is in use: {document.problems.join('; ')}
            </p>
          )}
          {error !== null && (
            <p role="alert" className="m-0 text-meta text-err">
              {error}
            </p>
          )}
        </li>
      </SettingGroup>
    </div>
  );
}
