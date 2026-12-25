/**
 * SETTINGS › FILES: the YAML files this machine's settings live in (docs/config-files.md; today's
 * `config-files-settings.tsx`).
 *
 * The files are the source of truth, and this panel is one of their editors — beside `fy`, a text editor on the machine,
 * and an agent holding the `config_*` tools. It reads, for ONE machine:
 *
 * - **where the files are**, as an absolute path a person can copy and open there;
 * - **what is waiting for you** — an edit that loosens what the machine may spend or what its agents may do is held,
 *   with the tighter version in effect, until the owner confirms it (a passkey, from another device, is raised by the
 *   shell around the call);
 * - **what is wrong**, each issue located (`path:line:col`) with its plain fix;
 * - **every file**, grouped by what it configures, each with its state and "Edit as YAML".
 *
 * NO SECRET IS EVER ON THIS SCREEN: a file holds `${secret:NAME}` references and the daemon never returns a value.
 */
import { SettingGroup, SettingRow } from '@ferretry/app';
import './files.css';
import {
  Badge,
  type BadgeTone,
  browserClipboardWriter,
  Button,
  type ClipboardWriter,
  CopyButton,
  Loading,
  PanelPath,
} from '@ferretry/app/ui';
import { CircleAlert, FileCode2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { KernelClient } from '../lib/client.ts';
import {
  type ConfigFileState,
  type ConfigPending,
  type ConfigStatusView,
  confirmHeld,
  discardHeld,
  readConfigStatus,
  reasonOf,
} from './api.ts';
import { ConfigIssueList } from './config-issue-list.tsx';
import { ConfirmButton, type ConfirmState, DiscardButton, IDLE } from './confirm-button.tsx';
import { ConfigFileEditor } from './editor.tsx';
import { useConfigChanges } from './use-config-changes.ts';

/** What each plugin's files are called as the group a person looks for them under (today's per-kind words). */
const GROUP_WORDS: Readonly<Record<string, string>> = {
  kernel: 'Machine',
  logins: 'AI logins',
  runtimes: 'Runtimes',
  accounts: 'Default accounts',
  warden: 'Warden',
  lessons: 'Learning',
  voice: 'Voice',
  packs: 'Pack mode',
  ferrets: 'Ferret limits',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  mcp: 'MCP servers',
  skills: 'Skills',
  usage: 'Usage and pricing',
  browsers: 'Browser',
  access: 'Devices and access',
};

/** A group's heading: today's word for it, else the plugin's id as words. */
export const groupWords = (kind: string): string =>
  GROUP_WORDS[kind] ?? `${kind.charAt(0).toUpperCase()}${kind.slice(1).replace(/-/gu, ' ')}`;

const STATE_CHIPS: Readonly<Record<ConfigFileState, { readonly label: string; readonly tone: BadgeTone }>> = {
  ok: { label: 'OK', tone: 'ok' },
  invalid: { label: 'Invalid — last good in effect', tone: 'err' },
  pending: { label: 'Waiting', tone: 'warn' },
};

const CONFIG_HEADLINE = 'These settings live in files on this machine';

const plural = (count: number, one: string, many = `${one}s`): string => `${String(count)} ${count === 1 ? one : many}`;

/** "N files · M with errors · K waiting for you". */
export const configSummaryWords = (view: ConfigStatusView): string => {
  const broken = new Set(view.issues.filter(issue => issue.severity === 'error').map(issue => issue.path)).size;
  return `${plural(view.files.length, 'file')} · ${String(broken)} with errors · ${String(view.pending.length)} waiting for you`;
};

/** A path as words a browser may break after: a line ends at a `/` (the `<wbr>`), never in the middle of a name. */
function BreakablePath({ path }: { readonly path: string }) {
  const parts = path.split('/');
  return (
    <>
      {parts.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a path's parts are positional and never reordered
        <span key={index}>
          {index === 0 ? '' : '/'}
          {index === 0 ? null : <wbr />}
          {part}
        </span>
      ))}
    </>
  );
}

/** Joins a file's path onto the config directory, for "Open file path". */
const absoluteConfigPath = (directory: string, path: string): string => `${directory.replace(/\/+$/u, '')}/${path}`;

/** The id of a held request's row: the app's own deep-link row id, so the row is focusable (`tabIndex` -1). */
const heldRowId = (path: string): string => `settings-held-${path}`;

function PendingRow({
  pending,
  landed,
  state,
  discardState,
  onConfirm,
  onDiscard,
  onReview,
}: {
  readonly pending: ConfigPending;
  /** The request an address named: the row says so, beside its name. */
  readonly landed: boolean;
  readonly state: ConfirmState;
  readonly discardState: ConfirmState;
  readonly onConfirm: () => void;
  readonly onDiscard: () => void;
  readonly onReview: () => void;
}) {
  return (
    <SettingRow
      name={pending.path}
      settingId={`held-${pending.path}`}
      {...(landed ? { hint: <span className="font-semibold text-accent">This is the request you opened.</span> } : {})}
      wide
      dataAttributes={{ 'data-config-pending': pending.path }}
      control={() => (
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <ConfirmButton state={state} onConfirm={onConfirm} name={pending.path} />
          {/* Keyed by the version shown: a change that arrives while it asks closes the question, so "Discard it" never
              drops a version the person has not seen. */}
          <DiscardButton key={pending.etag} state={discardState} onDiscard={onDiscard} name={pending.path} />
          <Button type="button" className="min-h-[44px]" data-config-review={pending.path} onClick={onReview}>
            Review
          </Button>
        </span>
      )}
    >
      <ul className="m-0 flex list-disc flex-col gap-0.5 pb-3 pl-8 pr-panel">
        {pending.changes.map(change => (
          <li key={change} className="break-words text-ui leading-base text-fg">
            {change}
          </li>
        ))}
      </ul>
    </SettingRow>
  );
}

function FileRow({
  file,
  directory,
  write,
  onEdit,
}: {
  readonly file: ConfigStatusView['files'][number];
  readonly directory: string;
  readonly write: ClipboardWriter;
  readonly onEdit: () => void;
}) {
  const chip = STATE_CHIPS[file.state];
  const absolute = absoluteConfigPath(directory, file.path);
  return (
    <SettingRow
      name={file.path}
      wide
      dataAttributes={{ 'data-config-file': file.path }}
      // The whole path, wrapped at its `/` separators rather than cut or broken inside a name (only a single name longer
      // than the line breaks within it): it stays selectable, and it is in the title and beside the copy button too.
      hint={
        <code className="block break-words font-mono" title={absolute} data-config-file-path="">
          <BreakablePath path={absolute} />
        </code>
      }
      control={() => (
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" size="sm" className="min-h-[44px]" data-config-edit={file.path} onClick={onEdit}>
            Edit as YAML
          </Button>
          <span title={`Copy the full path of ${file.path}`} className="inline-flex">
            <CopyButton text={absolute} label={`Copy the full path of ${file.path}`} write={write} />
          </span>
          {/* After the buttons, so "Edit as YAML" and copy start at one x on every row whatever the state's words. */}
          <Badge className="max-w-full whitespace-normal" tone={chip.tone} data-config-file-state={file.state}>
            {chip.label}
          </Badge>
        </span>
      )}
    />
  );
}

/** The loaded panel, apart from the reads, so every state it shows can be rendered from plain values. */
export function ConfigFilesPanel({
  view,
  write,
  confirming,
  discarding,
  looking,
  onConfirm,
  onDiscard,
  onEdit,
}: {
  readonly view: ConfigStatusView;
  /** The held request an address named, when one did. */
  readonly looking: string | null;
  readonly write: ClipboardWriter;
  /** Each held edit's confirmation, by path. */
  readonly confirming: Readonly<Record<string, ConfirmState>>;
  /** Each held edit's discard, by path. */
  readonly discarding: Readonly<Record<string, ConfirmState>>;
  readonly onConfirm: (pending: ConfigPending) => void;
  readonly onDiscard: (pending: ConfigPending) => void;
  readonly onEdit: (path: string) => void;
}) {
  const kinds = [...new Set(view.files.map(file => file.kind))].sort((a, b) =>
    groupWords(a).localeCompare(groupWords(b)),
  );
  const groups = kinds.map(kind => ({ kind, files: view.files.filter(file => file.kind === kind) }));
  return (
    <section className="flex min-w-0 flex-col" aria-labelledby="config-files-heading" data-config-files-panel="">
      <div className="mb-6 flex min-w-0 flex-col gap-1">
        <h3 id="config-files-heading" className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
          <FileCode2 size={16} aria-hidden="true" className="shrink-0 text-accent" />
          {CONFIG_HEADLINE}
        </h3>
        <div className="flex min-w-0 items-center gap-1">
          <PanelPath value={view.directory} className="min-w-0 text-cell text-fg" label="Configuration directory" />
          <span title="Copy the configuration directory" className="inline-flex">
            <CopyButton text={view.directory} label="Copy the configuration directory" write={write} />
          </span>
        </div>
        <p className="m-0 text-cell leading-base text-muted" data-config-summary="">
          {configSummaryWords(view)}
        </p>
      </div>

      {view.pending.length > 0 ? (
        <div data-config-section="pending">
          <SettingGroup label="Waiting for you">
            <li className="px-panel py-2 text-cell leading-base text-muted">
              These edits loosen what this machine allows, so the earlier version stays in effect until you confirm or
              discard them.
            </li>
            {view.pending.map(pending => (
              <PendingRow
                key={pending.path}
                pending={pending}
                landed={looking === pending.path}
                state={confirming[pending.path] ?? IDLE}
                discardState={discarding[pending.path] ?? IDLE}
                onConfirm={() => onConfirm(pending)}
                onDiscard={() => onDiscard(pending)}
                onReview={() => onEdit(pending.path)}
              />
            ))}
          </SettingGroup>
        </div>
      ) : null}

      {view.issues.length > 0 ? (
        <div data-config-section="issues">
          <SettingGroup label="Problems">
            <li className="min-w-0 px-panel">
              <ConfigIssueList issues={view.issues} />
            </li>
          </SettingGroup>
        </div>
      ) : null}

      <div data-config-section="files">
        {groups.length === 0 ? (
          <p className="m-0 text-cell leading-base text-muted" data-config-files-empty="">
            No configuration files yet. A file appears here once this machine is set up.
          </p>
        ) : (
          groups.map(group => (
            <div key={group.kind} data-config-group={group.kind}>
              <SettingGroup label={groupWords(group.kind)}>
                {group.files.map(file => (
                  <FileRow
                    key={file.path}
                    file={file}
                    directory={view.directory}
                    write={write}
                    onEdit={() => onEdit(file.path)}
                  />
                ))}
              </SettingGroup>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

type StatusLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly view: ConfigStatusView }
  | { readonly status: 'failed'; readonly sentence: string };

/**
 * The file an address asks for (`?file=logins/work.yaml`): another screen's link to ONE file, such as Settings › Runtimes' card of login
 * files. A file with a held request lands on that request's ROW (its name in focus, Confirm one Tab away: Confirm acts at the first
 * press, so a second Enter on the link that brought the person here must never reach it); any other file opens its editor.
 */
const requestedFile = (): string | null => {
  const asked = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).get('file');
  return asked === null || asked === '' ? null : asked;
};

/** Settings › Files for one daemon: the status read, kept fresh, and the editor sheet over it. */
export function ConfigFilesSurface({
  client,
  write = browserClipboardWriter(),
}: {
  readonly client: KernelClient;
  readonly write?: ClipboardWriter;
}) {
  const [load, setLoad] = useState<StatusLoad>({ status: 'loading' });
  const [reads, setReads] = useState(0);
  // Set by the "Try again" press and spent by the read it causes: that read is the person's, so it may ask for the
  // passkey again after a Cancel; a read the page makes by itself never does.
  const pressed = useRef(false);
  const [editing, setEditing] = useState<string | null>(null);
  // The file the address names opens once, when the status says the machine has it: an address cannot open a path nobody has.
  const asked = useRef<string | null>(requestedFile());
  const [looking, setLooking] = useState<string | null>(null);
  useEffect(() => {
    if (load.status !== 'ready' || asked.current === null) return;
    const wanted = asked.current;
    asked.current = null;
    if (load.view.pending.some(held => held.path === wanted)) setLooking(wanted);
    else if (load.view.files.some(file => file.path === wanted)) setEditing(wanted);
  }, [load]);
  // The held request the address names: its row scrolled into view and focused (never its Confirm button).
  useEffect(() => {
    if (looking === null) return;
    const row = document.querySelector<HTMLElement>(`[data-config-confirm="${CSS.escape(looking)}"]`);
    row?.scrollIntoView?.({ block: 'center' });
    row?.focus();
  }, [looking]);
  const [confirming, setConfirming] = useState<Readonly<Record<string, ConfirmState>>>({});
  const [discarding, setDiscarding] = useState<Readonly<Record<string, ConfirmState>>>({});

  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` is the re-read trigger
  useEffect(() => {
    let current = true;
    const press = pressed.current;
    pressed.current = false;
    readConfigStatus(client, press).then(
      view => {
        if (current) setLoad({ status: 'ready', view });
      },
      (cause: unknown) => {
        if (current) setLoad({ status: 'failed', sentence: reasonOf(cause) });
      },
    );
    return () => {
      current = false;
    };
  }, [client, reads]);

  const reread = useCallback(() => setReads(count => count + 1), []);
  const tryAgain = useCallback(() => {
    pressed.current = true;
    reread();
  }, [reread]);
  // What is in effect, what is broken and what waits — read again whenever any file moved, from anywhere.
  useConfigChanges(client, reread);

  const confirmPending = (pending: ConfigPending): void => {
    const mark = (state: ConfirmState): void => setConfirming(previous => ({ ...previous, [pending.path]: state }));
    mark({ status: 'busy' });
    void confirmHeld(client, pending).then(sentence => {
      mark(sentence === null ? IDLE : { status: 'failed', sentence });
      if (sentence === null) reread();
    });
  };

  const discardPending = (pending: ConfigPending): void => {
    const mark = (state: ConfirmState): void => setDiscarding(previous => ({ ...previous, [pending.path]: state }));
    mark({ status: 'busy' });
    void discardHeld(client, pending).then(sentence => {
      mark(sentence === null ? IDLE : { status: 'failed', sentence });
      // Dropped, or moved since: either way what waits is read again.
      reread();
    });
  };

  return (
    <>
      {load.status === 'ready' ? (
        <ConfigFilesPanel
          view={load.view}
          write={write}
          confirming={confirming}
          discarding={discarding}
          looking={looking}
          onConfirm={confirmPending}
          onDiscard={discardPending}
          onEdit={setEditing}
        />
      ) : null}
      {load.status === 'failed' ? (
        <section className="kt-panel p-panel" role="alert" data-config-files-failed="">
          <h3 className="m-0 flex items-center gap-2 text-row font-semibold text-fg">
            <CircleAlert size={16} aria-hidden="true" className="text-err" />
            This machine’s configuration files could not be read
          </h3>
          <p className="mb-0 mt-1 text-cell leading-base text-muted">{load.sentence}</p>
          <Button type="button" className="mt-2 min-h-[44px]" data-config-files-retry="" onClick={tryAgain}>
            Try again
          </Button>
        </section>
      ) : null}
      {load.status === 'loading' ? <Loading kind="panel" label="Reading this machine’s configuration files…" /> : null}
      {editing === null ? null : (
        <ConfigFileEditor
          key={editing}
          client={client}
          path={editing}
          onClose={() => setEditing(null)}
          onChanged={reread}
        />
      )}
    </>
  );
}
