/**
 * SETTINGS › PROJECT TOOLS: the tools of one project, what each gives, what is waiting for the owner, and a search of the
 * Nix list. The page installs nothing and approves nothing: it sends one fixed message to the ferret the person picks, that
 * ferret raises the ordinary `fy tool need` request, and the request is answered on the ask itself, which the page links to.
 */
import { daemonHomeHref, SettingGroup, useOptionalRouter } from '@ferretry/app';
import { newFerretHandoff } from '@ferretry/core-ferrets/contract';
import { Badge, Button, ConfirmToSee, ExternalLink, RouteLink, SelectBox, Spinner } from '@ferretry/app/ui';
import { Search } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { ToolNeedRow, ToolSearchAnswer } from '../../contract/index.ts';
import { reasonOf, searchPackages, sendToFerret, type ToolsClient, type ToolsProject } from '../lib/tools-api.ts';
import {
  type Ask,
  askForEntry,
  askMessage,
  buttonWords,
  ferretName,
  ferretsOfProject,
  installsState,
  toolFacts,
  toolsOfProject,
  unseenAsks,
} from '../lib/tools-model.ts';
import { useTools } from './use-tools.ts';

/** An ask's button holds a package name, however long: it wraps inside the screen instead of being cut off. */
const ASK_BUTTON =
  '!h-auto min-h-[var(--control-h-sm)] max-w-full !whitespace-normal py-1 text-left [overflow-wrap:anywhere]';

/** A message the person sent from this page: shown at once, before the daemon answers. */
interface Sent {
  readonly sendId: string;
  readonly project: string;
  readonly ferret: { readonly id: string; readonly name: string };
  readonly ask: Ask;
  readonly state: 'sending' | 'sent' | 'failed';
  readonly error?: string;
}

/** How one row asks: a button naming the ferret, or what was already done, or the way to start a ferret. */
type AskSlot = (ask: Ask) => ReactNode;

export function ToolsTab({ client, daemon }: { readonly client: ToolsClient; readonly daemon: string | undefined }) {
  const { data, error, stepUp, confirm, reload } = useTools(client);
  const router = useOptionalRouter();
  const [chosenProject, setProject] = useState('');
  const [chosenFerret, setFerret] = useState('');
  const [sent, setSent] = useState<readonly Sent[]>([]);
  const [words, setWords] = useState('');
  const [searching, setSearching] = useState(false);
  const [answer, setAnswer] = useState<ToolSearchAnswer>();
  const [searchError, setSearchError] = useState<string>();
  const picker = useRef<HTMLDivElement>(null);

  // What has been seen is forgotten for good, so it cannot come back once the request is answered.
  useEffect(() => {
    if (data === undefined) return;
    setSent(known => {
      const left = unseenAsks(known, data.needs, data.tools);
      return left.length === known.length ? known : left;
    });
  }, [data]);

  if (data === undefined)
    return (
      <div className="min-w-0" data-tools-tab="">
        {stepUp ? (
          <ConfirmToSee onConfirm={confirm} />
        ) : error === undefined ? (
          <p className="m-0 flex items-center gap-2 text-meta text-fg-soft" role="status">
            <Spinner size={16} /> Reading tools…
          </p>
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p className="m-0 text-meta text-err" role="alert">
              {error}
            </p>
            <Button type="button" onClick={reload}>
              Try again
            </Button>
          </div>
        )}
      </div>
    );

  const open = data.projects.filter(candidate => candidate.archivedAt === undefined);
  const project: ToolsProject | undefined = open.find(candidate => candidate.id === chosenProject) ?? open[0];
  if (project === undefined)
    return (
      <p className="m-0 text-meta text-fg-soft" data-tools-tab="">
        Tools are added to a project. Add a project first, then come back here.
      </p>
    );

  const ferrets = ferretsOfProject(data.ferrets, project, data.projects);
  const ferret = ferrets.find(candidate => candidate.id === chosenFerret) ?? ferrets[0];
  const { installed, available } = toolsOfProject(data.tools, project.id);
  const needs = data.needs.filter(need => need.project.id === project.id);
  // A sent message gives way to the request or the install it led to.
  const mine = unseenAsks(sent, data.needs, data.tools).filter(entry => entry.project === project.id);

  const link = (path: string, label: string, handOver?: string) =>
    daemon === undefined ? null : (
      <RouteLink
        className={`kt-btn kt-btn--sm ${ASK_BUTTON}`}
        to={`${daemonHomeHref(daemon)}${path}`}
        onNavigate={to => {
          // The words go across in memory, never in the address.
          if (handOver !== undefined) newFerretHandoff.give(daemon, handOver);
          router?.navigate(to);
        }}
      >
        {label}
      </RouteLink>
    );
  const chat = (ferretId: string, query = '') => `/ferrets/${encodeURIComponent(ferretId)}/chat${query}`;

  const deliver = async (entry: Sent) => {
    const message = askMessage(entry.ask);
    if (message === undefined) return;
    // Only an entry still there is marked: one dismissed or already answered while sending stays gone.
    const mark = (next: Sent) => setSent(known => known.map(one => (one.sendId === next.sendId ? next : one)));
    const going: Sent = { ...entry, state: 'sending' };
    setSent(known =>
      known.some(one => one.sendId === going.sendId)
        ? known.map(one => (one.sendId === going.sendId ? going : one))
        : [...known, going],
    );
    try {
      await sendToFerret(client, entry.ferret.id, message, entry.sendId);
      mark({ ...entry, state: 'sent' });
      reload();
    } catch (reason) {
      mark({ ...entry, state: 'failed', error: reasonOf(reason) });
    }
  };

  const dismiss = (entry: Sent) => setSent(known => known.filter(one => one.sendId !== entry.sendId));
  const dismissButton = (entry: Sent) => (
    <Button type="button" size="sm" variant="quiet" onClick={() => dismiss(entry)}>
      Dismiss
    </Button>
  );
  /** A message that did not go, wherever its tool is drawn: send it again, ask another ferret, or let it go. */
  const failedActions = (entry: Sent) => (
    <div className="flex flex-wrap items-center gap-2" data-tools-failed="">
      <Button type="button" size="sm" onClick={() => void deliver(entry)}>
        Try again
      </Button>
      {ferrets.length > 1 ? (
        <Button
          type="button"
          size="sm"
          onClick={() => {
            dismiss(entry);
            picker.current?.querySelector('button')?.focus();
          }}
        >
          Choose another ferret
        </Button>
      ) : (
        link(`/new?folder=${encodeURIComponent(project.path)}`, 'Start another ferret', askMessage(entry.ask))
      )}
      {dismissButton(entry)}
    </div>
  );

  const askSlot: AskSlot = ask => {
    const waiting = needs.find(need => need.tool === ask.name);
    if (waiting !== undefined) return <Badge tone="warn">Waiting for you</Badge>;
    const pending = mine.find(entry => entry.ask.name === ask.name);
    if (pending?.state === 'failed')
      return (
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <Badge tone="err">Not sent</Badge>
          {failedActions(pending)}
        </div>
      );
    if (pending !== undefined) return <Badge tone="pend">{pending.state === 'sending' ? 'Sending…' : 'Asked'}</Badge>;
    const message = askMessage(ask);
    if (message === undefined) return null;
    if (ferret === undefined)
      return link(
        `/new?folder=${encodeURIComponent(project.path)}`,
        `New ferret to ${ask.kind === 'add' ? 'add' : 'set up'} ${ask.name}`,
        message,
      );
    return (
      <Button
        type="button"
        size="sm"
        className={ASK_BUTTON}
        onClick={() =>
          void deliver({
            sendId: crypto.randomUUID(),
            project: project.id,
            ferret: { id: ferret.id, name: ferretName(ferret) },
            ask,
            state: 'sending',
          })
        }
      >
        {buttonWords(ask, ferretName(ferret))}
      </Button>
    );
  };

  const search = async (event: FormEvent) => {
    event.preventDefault();
    const wanted = words.trim();
    if (wanted === '' || searching) return;
    setSearching(true);
    setSearchError(undefined);
    try {
      setAnswer(await searchPackages(client, wanted));
    } catch (reason) {
      setSearchError(reasonOf(reason));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="min-w-0" data-tools-tab="">
      <div className="mb-6 flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="flex min-w-0 flex-col gap-1 sm:w-64">
          <span className="text-meta text-fg-soft">Project</span>
          <SelectBox
            label="Project"
            value={project.id}
            options={open.map(candidate => ({ value: candidate.id, label: candidate.name }))}
            onChange={value => {
              setProject(value);
              setFerret('');
            }}
          />
        </div>
        {ferret === undefined ? null : (
          <div className="flex min-w-0 flex-col gap-1 sm:w-64" ref={picker}>
            <span className="text-meta text-fg-soft">Ferret that asks</span>
            <SelectBox
              label="Ferret that asks"
              value={ferret.id}
              options={ferrets.map(candidate => ({ value: candidate.id, label: ferretName(candidate) }))}
              onChange={setFerret}
            />
          </div>
        )}
      </div>
      {ferret === undefined ? (
        <p className="m-0 mb-6 text-meta text-fg-soft" data-tools-no-ferret="">
          No ferret is running in {project.name}. To ask for a tool, start one: the request is filled in for you.
        </p>
      ) : null}
      {stepUp ? <ConfirmToSee onConfirm={confirm} /> : null}
      {error === undefined ? null : (
        <p className="m-0 mb-4 text-meta text-err" role="alert">
          {error}
        </p>
      )}

      {needs.length === 0 && mine.length === 0 ? null : (
        <SettingGroup label="Waiting">
          {needs.map((need: ToolNeedRow) => (
            <Row
              key={need.ask}
              title={need.tool}
              badge={<Badge tone="warn">Waiting for you</Badge>}
              lines={[`${need.ferret === undefined ? 'A ferret' : nameOf(data.ferrets, need.ferret)} asked for it.`]}
              action={
                need.ferret === undefined
                  ? null
                  : link(chat(need.ferret, `?ask=${encodeURIComponent(need.ask)}`), 'Open request')
              }
            />
          ))}
          {mine.map(entry => (
            <Row
              key={entry.sendId}
              title={entry.ask.name}
              badge={
                entry.state === 'failed' ? (
                  <Badge tone="err">Not sent</Badge>
                ) : (
                  <Badge tone="pend">{entry.state === 'sending' ? 'Sending…' : 'Asked'}</Badge>
                )
              }
              lines={[
                entry.state === 'failed'
                  ? (entry.error ?? 'The message did not go.')
                  : entry.ask.kind === 'add'
                    ? `${entry.ferret.name} has your message. Its request shows here when it arrives.`
                    : `${entry.ferret.name} has your message. Follow it in the chat.`,
              ]}
              action={
                entry.state === 'failed' ? (
                  failedActions(entry)
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    {link(chat(entry.ferret.id), 'Open chat')}
                    {dismissButton(entry)}
                  </div>
                )
              }
            />
          ))}
        </SettingGroup>
      )}

      <SettingGroup label={`In ${project.name}`}>
        {installed.length === 0 ? (
          <li className="py-3 pl-panel pr-1 text-meta text-fg-soft">
            No tools yet. Ask for one below: a ferret gets it on its next start.
          </li>
        ) : (
          installed.map(({ tool, installs }) => {
            const state = installsState(installs);
            return (
              <Row
                key={tool.name}
                title={tool.title ?? tool.name}
                badge={<Badge tone={state.tone}>{state.words}</Badge>}
                lines={[
                  tool.describe,
                  <>
                    Ferrets run <code className="font-mono">{tool.name}</code>
                    {installs.length > 1
                      ? ` · installs: ${installs.map(row => (row.default ? `${row.install} (default)` : row.install)).join(', ')}`
                      : ''}
                  </>,
                  toolFacts(tool).join(' · '),
                ]}
              />
            );
          })
        )}
      </SettingGroup>

      {available.length === 0 ? null : (
        <SettingGroup label="On this machine">
          {available.map(tool => (
            <Row
              key={tool.name}
              title={tool.title ?? tool.name}
              lines={[tool.describe, toolFacts(tool).join(' · ')]}
              action={askSlot({ kind: 'add', name: tool.name })}
            />
          ))}
        </SettingGroup>
      )}

      <SettingGroup label="Find a tool">
        <li className="flex min-w-0 flex-col gap-2 py-3 pl-panel pr-1">
          <form className="flex min-w-0 items-stretch gap-2" onSubmit={event => void search(event)}>
            <input
              type="search"
              className="kt-input min-w-0 flex-1"
              aria-label="Search the Nix package list"
              placeholder="Search Nix packages, such as jq"
              maxLength={100}
              value={words}
              onChange={event => setWords(event.target.value)}
            />
            <Button
              type="submit"
              variant="primary"
              // As tall as the box beside it.
              className="!h-auto"
              busy={searching}
              busyLabel="Searching…"
              icon={<Search size={16} aria-hidden="true" />}
              disabled={words.trim() === ''}
            >
              Search
            </Button>
          </form>
          {searching ? (
            <p className="m-0 text-meta text-fg-soft" role="status">
              The first search downloads the package list, so it can take a minute.
            </p>
          ) : null}
          {searchError === undefined ? null : (
            <p className="m-0 text-meta text-err" role="alert">
              {searchError}
            </p>
          )}
          {answer !== undefined && 'unavailable' in answer ? (
            <p className="m-0 text-meta text-warn" role="status">
              {answer.unavailable}
            </p>
          ) : null}
          {answer !== undefined && 'results' in answer ? (
            <p className="m-0 text-meta text-fg-soft" role="status">
              {answer.total === 0
                ? 'Nothing found. Try another word.'
                : answer.total > answer.results.length
                  ? `Showing ${String(answer.results.length)} of ${String(answer.total)}. Add a word to narrow it.`
                  : `${String(answer.total)} found.`}
            </p>
          ) : null}
        </li>
        {answer !== undefined && 'results' in answer
          ? answer.results.map(entry => {
              const ask = askForEntry(entry, data.tools.packages);
              const here = ask !== undefined && installed.some(one => one.tool.name === ask.name);
              return (
                <Row
                  key={entry.attr}
                  title={entry.attr}
                  note={entry.version}
                  lines={[
                    entry.description,
                    <>
                      {entry.license === undefined ? 'Licence not listed' : `Licence: ${entry.license}`}
                      {entry.homepage?.startsWith('https://') ? (
                        <>
                          {' · '}
                          <ExternalLink className="underline" href={entry.homepage}>
                            Website
                          </ExternalLink>
                        </>
                      ) : null}
                    </>,
                  ]}
                  action={here ? <Badge tone="ok">In this project</Badge> : ask === undefined ? null : askSlot(ask)}
                />
              );
            })
          : null}
      </SettingGroup>
    </div>
  );
}

const nameOf = (ferrets: Parameters<typeof ferretsOfProject>[0], id: string): string => {
  const found = ferrets.find(ferret => ferret.id === id);
  return found === undefined ? id : ferretName(found);
};

/** One tool: its name and state, a few short lines, and at most one action. Stacked on a phone, side by side when there is room. */
function Row({
  title,
  note,
  badge,
  lines,
  action,
}: {
  readonly title: string;
  readonly note?: string | undefined;
  readonly badge?: ReactNode;
  readonly lines: readonly ReactNode[];
  readonly action?: ReactNode;
}) {
  return (
    <li
      className="flex min-w-0 flex-col items-start gap-2 py-3 pl-panel pr-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
      data-tool-row={title}
    >
      <div className="flex min-w-0 max-w-full flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <strong className="min-w-0 break-words text-ui">{title}</strong>
          {note === undefined ? null : <span className="text-meta text-fg-soft">{note}</span>}
          {badge}
        </div>
        {lines.map((line, index) =>
          line === undefined ? null : (
            // The lines of one row never reorder, so their place is their identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed order
            <p key={index} className="m-0 min-w-0 break-words text-meta leading-base text-fg-soft">
              {line}
            </p>
          ),
        )}
      </div>
      {action === undefined || action === null ? null : (
        <div className="min-w-0 max-w-full sm:max-w-[45%] sm:shrink-0">{action}</div>
      )}
    </li>
  );
}
