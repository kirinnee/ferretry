/**
 * SETTINGS › WRITING: the one prompt every ferret follows for titles, tasks, agendas and topic pages, shown whole and
 * editable. The file `writing.yaml` is the source of truth; a save names the etag the owner read, so it never lands over
 * a change they have not seen. A save that is REFUSED (the file moved, or the words were not accepted) never costs the
 * owner their draft: it stays in the editor, the text stored now is shown beside it, and they retry or take it. A save
 * that is HELD says the old prompt is still in effect. Running ferrets are told a saved prompt; new ones read it at launch.
 */
import { daemonOfClient, SettingGroup, UnsavedHint, useRead, useAction } from '@ferretry/app';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import { Button, Textarea, WaitsForYourOk } from '@ferretry/app/ui';
import { RotateCcw, Save } from 'lucide-react';
import { useMemo, useState } from 'react';
import { type WritingDocument, WritingEndpoints } from '../contract/index.ts';
/** The client bound to the daemon on screen. */
interface WritingConnection {
  /** A stable identity for the daemon on screen: a switch of daemon starts a view from nothing. */
  readonly key: string;
  readonly client: Pick<PluginClient, 'call'>;
}

/**
 * A daemon sentence can open lower case ("changing the settings … needs a passkey confirmation"): it is shown on its own
 * line, so it starts a sentence. A file name ("writing.yaml changed …") is left as written.
 */
const asSentence = (text: string): string =>
  /^[a-z]+\s/u.test(text) ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text;

const writingErrorMessage = (reason: unknown): string =>
  reason instanceof Error ? asSentence(reason.message) : 'The writing prompt is unavailable on this daemon.';

/** What waits, as one sentence: the daemon's fragments joined, with a full stop unless one is already there. */
const sentenceOf = (parts: readonly string[]): string => {
  const joined = parts.join('; ');
  return /[.!?]$/u.test(joined) ? joined : `${joined}.`;
};

export function WritingSettings({ connection }: { readonly connection: WritingConnection }) {
  const api = useMemo(() => endpointsClient(WritingEndpoints, connection.client), [connection.client]);
  const read = useRead(call => api.read(call), [api, connection.key]);
  const document = read.value ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const [draftFor, setDraftFor] = useState(connection);
  if (draftFor.client !== connection.client || draftFor.key !== connection.key) {
    setDraftFor(connection);
    setDraft(null);
  }
  const text = draft ?? document?.text ?? '';
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  /** The text stored now, shown beside the draft after a refused save (the owner's draft is never replaced by it). */
  const [stored, setStored] = useState<string | null>(null);
  /** The words of a save that went in as a HELD edit: they are in the file, but the old prompt is still the one in effect. */
  const [held, setHeld] = useState<string | null>(null);
  /** Typed and in no file yet: leaving the page would lose it. */
  const unsaved = document !== null && text !== document.text && text !== held;

  const show = (next: WritingDocument) => {
    read.set(() => next);
    setDraft(next.text);
  };

  const save = useAction(async (text: string) => {
    if (document === null) return;
    setDraft(current => current ?? document.text);
    setError(null);
    setSaved(false);
    setHeld(null);
    setStored(null);
    try {
      const next = await api.write({ body: { text, etag: document.etag } });
      const tookEffect = next.inEffect;
      show(next);
      // A held save keeps what the owner wrote in the editor: it is on disk, waiting for them.
      if (!tookEffect) setDraft(text);
      setHeld(tookEffect ? null : text);
      setSaved(tookEffect);
    } catch (reason) {
      setError(writingErrorMessage(reason));
      // The file moved, or the save was refused: keep the owner's draft and take the new etag so a retry is a choice they
      // make. Show what is stored now beside it only when the file MOVED; a refusal that left it as it was (the passkey
      // sheet closed, a raw secret) has nothing new to show, and the editor's own words were the stored ones.
      await api.read().then(
        next => {
          const moved = next.etag !== document.etag;
          read.set(() => next);
          if (moved) setStored(next.text);
        },
        () => undefined,
      );
    }
  });
  const saving = save.busy;
  const failure = error ?? (read.error === undefined ? null : writingErrorMessage(read.error));

  return (
    <div className="min-w-0" data-writing-prompt="">
      <SettingGroup label="Writing prompt">
        <li className="flex min-w-0 flex-col gap-2 py-3 pl-panel pr-1">
          <p className="m-0 text-meta leading-base text-muted">
            Every ferret follows this when it writes a task title or spec, an agenda ask, a topic page or any title. It
            is Durian Markdown.{' '}
            {document?.isDefault === true ? 'This is the built-in prompt.' : 'This is your own prompt.'}
          </p>
          <Textarea
            aria-label="Writing prompt"
            rows={16}
            // `!` because `.kt-input` sets its own min-height. The size is the shared input size: never under 16px on a phone.
            className="!min-h-[280px]"
            disabled={document === null || saving}
            value={text}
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
              disabled={document === null || text === document.text}
              onClick={() => void save.run(text)}
            >
              Save
            </Button>
            <Button
              type="button"
              icon={<RotateCcw size={16} aria-hidden="true" />}
              disabled={document === null || saving || document.isDefault}
              onClick={() => void save.run('')}
            >
              Use the built-in prompt
            </Button>
            <UnsavedHint dirty={unsaved} />
            {saved && (
              <span role="status" className="text-meta text-muted">
                Saved. Running ferrets were told; new ferrets follow it.
              </span>
            )}
          </div>
          {failure !== null && (
            <p role="alert" className="m-0 text-meta text-err">
              {failure}
            </p>
          )}
          {document !== null && document.held.length > 0 && (
            <p role="status" className="m-0 text-meta text-warn">
              An edit of writing.yaml is held: {sentenceOf(document.held)}
              {held !== null ? ' Your save is that edit, so the old prompt is still in effect.' : ''}
            </p>
          )}
          <WaitsForYourOk
            daemon={daemonOfClient(connection.client)}
            file="writing.yaml"
            onAnswered={() => {
              // Allowed, refused or taken back, here or on another device: read what is in effect; the draft stays.
              setHeld(null);
              void read.refresh();
            }}
          />
          {stored !== null && (
            <div className="flex min-w-0 flex-col gap-2" data-writing-stored="">
              <p className="m-0 text-meta text-muted">Stored now (your draft above is kept):</p>
              <pre className="m-0 max-h-64 overflow-auto whitespace-pre-wrap rounded-control border border-border bg-surface-2 p-2 font-mono text-meta">
                {stored}
              </pre>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => {
                    setDraft(stored);
                    setStored(null);
                    setError(null);
                  }}
                >
                  Use the stored text
                </Button>
                <Button type="button" disabled={saving} onClick={() => void save.run(text)}>
                  Save my draft over it
                </Button>
              </div>
            </div>
          )}
          {document !== null && document.problems.length > 0 && (
            <p role="alert" className="m-0 text-meta text-err">
              writing.yaml has a problem, so the last good version is in use: {sentenceOf(document.problems)}
            </p>
          )}
        </li>
      </SettingGroup>
    </div>
  );
}
