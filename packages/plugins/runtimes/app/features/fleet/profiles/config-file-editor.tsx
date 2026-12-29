/**
 * EDIT AS YAML: one configuration file in a sheet, over the kernel's `/v1/config/file` (docs/config-files.md, D2 #3).
 * Today's `ConfigFileEditor` (Settings › Files), moved into the Runtimes app half for a profile's file.
 *
 * ## NO SECRET IS EVER ON THIS SCREEN
 *
 * A file holds `${secret:NAME}` references, never a value, and the daemon never returns one. The editor says so under
 * the text, because the one way a key ends up in a file is somebody pasting it there; the kernel refuses it anyway.
 *
 * ## AN EDIT IS MADE AGAINST WHAT WAS READ
 *
 * A save carries the etag of the text it was edited from. If the file changed on the machine since, the save is
 * refused and the editor offers to reload — it never silently overwrites somebody else's edit, and never silently
 * drops this one. An edit that loosens what the machine allows is saved and HELD for the owner: the Requests window opens
 * for it (its Allow is the only yes), and this sheet draws one line, "Waiting for your OK", with Decide to open it again.
 */

import { CircleAlert, FileCode2, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { daemonOfClient } from '@ferretry/app';
import { Loading, PanelPath, WaitsForYourOk } from '@ferretry/app/ui';
import { useConfigFileChanges } from '../../../hooks/use-config-file-changes.ts';
import { useMachineChanges } from '../../../hooks/use-machine-changes.ts';
import type { LiveRuntimesClient } from '../../../lib/client.ts';
import {
  type ConfigFilePutResult,
  type ConfigFileView,
  type ConfigIssue,
  type ConfigPending,
  configErrorCode,
  configInvalidBody,
  nothingThere,
  readConfigFile,
  reasonOf,
  writeConfigFile,
} from '../../../lib/config-files.ts';
import { BottomSheet, Button } from '../../../ui.ts';
import type { FileEditorProps } from './profile-editor.tsx';

/** The command that stores a key, and the reference a file names it by — each shown as code. */
const CONFIG_SECRET_COMMAND = 'fy secret set NAME';
// biome-ignore lint/suspicious/noTemplateCurlyInString: the reference grammar, written out for a person to type
const CONFIG_SECRET_REFERENCE = '${secret:NAME}';

/** What a held change's own words say when the machine will not put it into effect: such a change has NO Confirm here (kernel `cannot-allow.ts` says the same; a unit row holds the two equal). */
export const CANNOT_ALLOW_WORDS = 'you cannot allow it here';

export const CONFLICT_SENTENCE =
  'This file changed on the machine since you opened it, so nothing was saved. Reload to edit the newer version.';

/** Where an issue is: `path:line:col`, as far as the daemon could place it. */
const issueLocation = (issue: ConfigIssue): string =>
  [issue.path, issue.line, issue.line === undefined ? undefined : issue.column]
    .filter(part => part !== undefined)
    .join(':');

function ConfigIssueList({ issues }: { readonly issues: readonly ConfigIssue[] }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-2 p-0" data-config-issues="">
      {issues.map((issue, index) => (
        <li
          // Issues have no id; a list is replaced whole on every read, so position is stable.
          key={`${issueLocation(issue)}-${String(index)}`}
          data-config-issue={issue.severity}
          className={
            issue.severity === 'error'
              ? 'flex min-w-0 items-start gap-2 rounded-panel border border-err-border bg-err-bg px-panel py-2'
              : 'flex min-w-0 items-start gap-2 rounded-panel border border-warn-border bg-warn-bg px-panel py-2'
          }
        >
          {issue.severity === 'error' ? (
            <CircleAlert size={14} aria-hidden="true" className="mt-1 shrink-0 text-err" />
          ) : (
            <TriangleAlert size={14} aria-hidden="true" className="mt-1 shrink-0 text-warn" />
          )}
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="sr-only">{issue.severity === 'error' ? 'Error' : 'Warning'}: </span>
            <PanelPath value={issueLocation(issue)} className="text-meta text-fg" />
            <span className="min-w-0 break-words text-ui leading-base text-fg">{issue.message}</span>
            {issue.fix === undefined ? null : (
              <span className="min-w-0 break-words text-meta leading-base text-muted">{issue.fix}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

type EditorLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly file: ConfigFileView }
  | { readonly status: 'failed'; readonly sentence: string };

/** What the last save came to. */
type SaveState =
  | { readonly status: 'idle' }
  | { readonly status: 'saving' }
  | { readonly status: 'applied' }
  | { readonly status: 'pending'; readonly pending: Pick<ConfigPending, 'path' | 'etag' | 'changes'> }
  | { readonly status: 'invalid'; readonly issues: readonly ConfigIssue[]; readonly sentence: string }
  | { readonly status: 'conflict' }
  /** The answer came while the person had typed on after the save: their words stay, the newer file is the base. */
  | { readonly status: 'kept' }
  | { readonly status: 'failed'; readonly sentence: string };

/** A save's result as the editor's next state. */
const savedState = (result: ConfigFilePutResult): SaveState =>
  result.outcome === 'pending'
    ? {
        status: 'pending',
        pending: result.pending ?? {
          path: result.path,
          etag: result.etag,
          changes: ['it loosens what this machine allows'],
        },
      }
    : { status: 'applied' };

/** A refused save as the editor's next state. */
const refusedState = (cause: unknown): SaveState => {
  const invalid = configInvalidBody(cause);
  if (invalid !== undefined) return { status: 'invalid', issues: invalid.issues, sentence: invalid.error };
  const code = configErrorCode(cause);
  if (code === 'config_invalid') return { status: 'invalid', issues: [], sentence: reasonOf(cause) };
  if (code === 'config_conflict') return { status: 'conflict' };
  return { status: 'failed', sentence: reasonOf(cause) };
};

export function ConfigFileEditor({
  client,
  path,
  onClose,
  onChanged,
  title = 'Edit as YAML',
  starter,
}: FileEditorProps & { readonly client: LiveRuntimesClient }) {
  const headingId = useId();
  const editorId = useId();
  const noteId = useId();
  const [load, setLoad] = useState<EditorLoad>({ status: 'loading' });
  const [draft, setDraft] = useState('');
  const [etag, setEtag] = useState('');
  const [save, setSave] = useState<SaveState>({ status: 'idle' });
  const [reads, setReads] = useState(0);
  const written = useRef(false);
  /** The text the last save sent: what the held edit is, to tell words typed after it from it. */
  const savedText = useRef<string | undefined>(undefined);
  /** The text this sheet last took from the machine: what the draft is measured against when an answer comes. */
  const knownText = useRef('');
  /** The newest draft, read AFTER a read of the file ends: words typed while the machine was answering are not lost. */
  const newestDraft = useRef('');
  newestDraft.current = draft;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` is the Reload trigger
  useEffect(() => {
    let current = true;
    setLoad({ status: 'loading' });
    readConfigFile(client, path).then(
      file => {
        if (!current) return;
        // A new file (`starter`) never opens one that somebody else made meanwhile: its text would be edited as if it were new.
        if (starter !== undefined && !nothingThere(file) && !written.current) {
          setLoad({ status: 'failed', sentence: `${path} is taken already. Close this and choose another name.` });
          return;
        }
        setLoad({ status: 'ready', file });
        knownText.current = file.exists ? file.text : (starter ?? file.text);
        setDraft(knownText.current);
        setEtag(file.etag);
        setSave({ status: 'idle' });
      },
      (cause: unknown) => {
        if (current) setLoad({ status: 'failed', sentence: `${path} could not be read. ${reasonOf(cause)}` });
      },
    );
    return () => {
      current = false;
    };
  }, [client, path, reads]);

  // Changed on the machine — a hand edit, `fy`, another device — and read again in place, unless the person has
  // started editing: their draft stays, and saving it says the file moved under them. It hears `runtimes.changed` (a
  // parsed value in effect moved) AND the kernel's `kernel.config-changed` for this file, which also names an edit held
  // for the owner, a discard and a newly broken file.
  const readAgain = (): void => {
    if (load.status !== 'ready' || draft !== load.file.text) return;
    readConfigFile(client, path).then(
      file => {
        // Typed while the machine was answering: the draft stays, and the next save says the file moved.
        if (newestDraft.current !== knownText.current) return;
        setLoad({ status: 'ready', file });
        knownText.current = file.text;
        setDraft(file.text);
        setEtag(file.etag);
      },
      () => undefined,
    );
  };
  useMachineChanges(client, ['catalogue'], readAgain);
  useConfigFileChanges(client, path, readAgain);

  const submit = (): void => {
    setSave({ status: 'saving' });
    savedText.current = draft;
    writeConfigFile(client, path, draft, etag).then(
      result => {
        written.current = true;
        setEtag(result.etag);
        setSave(savedState(result));
        onChanged(result.outcome === 'pending' ? 'held' : 'applied');
      },
      (cause: unknown) => setSave(refusedState(cause)),
    );
  };

  /** The machine lists the held edit no more (allowed, refused or taken back, here or on another device): read what is in effect. */
  const answered = (): void => {
    readConfigFile(client, path).then(
      file => {
        // What this sheet saved, or else what it read last: anything typed on top of that is the person's and is never thrown
        // away by an answer, from this device or another, however long the read took.
        const baseline = savedText.current ?? knownText.current;
        const typed = newestDraft.current !== baseline;
        const before = load.status === 'ready' ? load.file.text : knownText.current;
        setLoad({ status: 'ready', file });
        if (typed) {
          // The newer file is the base only when it is what this sheet knew or saved; a third hand's change keeps the old etag, so
          // the next Save says the file moved instead of going over it.
          if (file.text === baseline || file.text === before) setEtag(file.etag);
          knownText.current = file.text;
          savedText.current = undefined;
          setSave({ status: 'kept' });
          return;
        }
        setDraft(file.text);
        setEtag(file.etag);
        knownText.current = file.text;
        // Said only when what is in effect is the text that was saved; after a No it is the older one and nothing was applied.
        if (file.text === newestDraft.current) {
          setSave({ status: 'applied' });
          onChanged('applied');
        } else setSave({ status: 'idle' });
      },
      () => undefined,
    );
  };

  const fileIssues = load.status === 'ready' ? (load.file.issues ?? []) : [];
  const shownIssues = save.status === 'invalid' ? save.issues : save.status === 'idle' ? fileIssues : [];
  const saving = save.status === 'saving';

  return (
    <BottomSheet
      id="config-file-editor"
      open
      onClose={onClose}
      labelledBy={headingId}
      closeLabel="Close the editor"
      panelClassName="kt-details bg-surface"
      maxHeight="min(90dvh, calc(var(--app-h, 100dvh) - var(--gap-xs)))"
      zIndexClass="z-50"
    >
      <div className="shrink-0 border-b border-border px-panel pb-row-y" data-config-editor={path}>
        <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-1">
          <h2 id={headingId} className="m-0 flex items-center gap-2 font-display text-title font-semibold text-fg">
            <FileCode2 size={16} aria-hidden="true" className="shrink-0 text-accent" />
            {title}
          </h2>
          <PanelPath
            value={load.status === 'ready' ? (load.file.absolutePath ?? path) : path}
            className="text-cell text-muted"
            label="File"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-panel pb-4">
        <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-3 py-3">
          {load.status === 'loading' ? <Loading kind="page" label={`Reading ${path}…`} /> : null}
          {load.status === 'failed' ? (
            <p role="alert" className="m-0 text-cell leading-base text-err" data-config-editor-failed="">
              {load.sentence}
            </p>
          ) : null}
          {load.status === 'ready' ? (
            <>
              <label htmlFor={editorId} className="sr-only">
                {path}
              </label>
              <textarea
                id={editorId}
                aria-describedby={noteId}
                // `!` because `.kt-input` sets its own min-height, which left the editor two lines tall on a phone.
                className="kt-input !min-h-[16rem] w-full shrink-0 resize-y whitespace-pre font-mono text-cell leading-base"
                spellCheck={false}
                autoCapitalize="none"
                autoCorrect="off"
                disabled={saving}
                value={draft}
                data-config-editor-text=""
                onChange={event => {
                  setDraft(event.target.value);
                  // An edit makes the last answer stale; the box is disabled while a save is in flight.
                  setSave({ status: 'idle' });
                }}
              />
              <p id={noteId} className="m-0 text-meta leading-base text-muted" data-config-secret-note="">
                Never paste a key here: store it with <code className="font-mono text-fg">{CONFIG_SECRET_COMMAND}</code>{' '}
                and write <code className="font-mono text-fg">{CONFIG_SECRET_REFERENCE}</code>.
              </p>
              {save.status === 'invalid' ? (
                <p role="alert" className="m-0 text-ui leading-base text-err" data-config-save="invalid">
                  {save.sentence}
                </p>
              ) : null}
              {shownIssues.length > 0 ? <ConfigIssueList issues={shownIssues} /> : null}
              {save.status === 'conflict' ? (
                <div
                  role="alert"
                  className="flex min-w-0 flex-wrap items-center gap-2 rounded-panel border border-warn-border bg-warn-bg px-panel py-2"
                  data-config-save="conflict"
                >
                  <span className="min-w-0 flex-1 text-ui leading-base text-warn">{CONFLICT_SENTENCE}</span>
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    data-config-reload=""
                    onClick={() => setReads(reads + 1)}
                  >
                    Reload
                  </Button>
                </div>
              ) : null}
              {save.status === 'kept' ? (
                <p role="status" className="m-0 text-ui leading-base text-muted" data-config-save="kept">
                  The file changed; yours is still here.
                </p>
              ) : null}
              {save.status === 'failed' ? (
                <p role="alert" className="m-0 text-ui leading-base text-err" data-config-save="failed">
                  Nothing was saved. {save.sentence}
                </p>
              ) : null}
              {save.status === 'applied' ? (
                <p role="status" className="m-0 text-ui font-semibold leading-base text-ok" data-config-save="applied">
                  In effect
                </p>
              ) : null}
              {save.status === 'pending' ? (
                <div data-config-save="pending" className="flex min-w-0 flex-col gap-2">
                  {save.pending.changes.some(change => change.includes(CANNOT_ALLOW_WORDS)) ? (
                    <span
                      role="status"
                      className="rounded-panel border border-warn-border bg-warn-bg px-panel py-2 text-ui leading-base text-fg"
                    >
                      Saved — it waits: {save.pending.changes.join('; ')}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {/* Drawn for this file whatever the sheet says: typing a letter or opening the sheet again must not hide a file that still waits. */}
              {save.status === 'pending' &&
              save.pending.changes.some(change => change.includes(CANNOT_ALLOW_WORDS)) ? null : (
                <WaitsForYourOk daemon={daemonOfClient(client)} file={path} onAnswered={answered} />
              )}
            </>
          ) : null}
          <div className="flex flex-col-reverse gap-sm sm:flex-row sm:justify-end">
            <Button type="button" className="min-h-[44px]" data-config-cancel="" onClick={onClose}>
              {save.status === 'applied' || save.status === 'pending' ? 'Close' : 'Cancel'}
            </Button>
            <Button
              type="button"
              variant="primary"
              className="min-h-[44px]"
              data-config-submit=""
              disabled={load.status !== 'ready' || saving}
              onClick={submit}
            >
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </div>
    </BottomSheet>
  );
}
