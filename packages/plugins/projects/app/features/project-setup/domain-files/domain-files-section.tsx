/**
 * THE OTHER DOMAINS' PANELS on a project's Settings screen: one body per domain that keeps a file for the project. Each
 * names the file, says in one line what it holds now (or that it is broken, waiting or not shown), and then either draws
 * its owner's own control (Board's switch) or points at the owner's screen. A device that may not change a file sees
 * the reading and no control. Nothing here writes: the file stays its owner's.
 */
import { controlState, useViewPlace } from '@ferretry/app';
import { Button, Loading } from '@ferretry/app/ui';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { ProjectBoardSwitch, switchProvenance } from '../../../views/project-board-switch.tsx';
import { readLoopsFile, readToolsView, readWatchRow } from './domain-files-api.ts';
import {
  DOMAIN_FILES,
  type DomainFileId,
  FILE_ONLY_LINE,
  loopsSummary,
  OWNER_LINE,
  pullsScreenPath,
  pullsSummary,
  type Summary,
  toolsSummary,
} from './domain-files-model.ts';

type Reading =
  | { readonly phase: 'reading' }
  /** The daemon said this device may not read it: a sentence, not a failure. */
  | { readonly phase: 'denied' }
  | { readonly phase: 'failed'; readonly message: string }
  /** `refreshFailed`: this is the last good reading, and the read after it did not answer. */
  | { readonly phase: 'ready'; readonly summary: Summary; readonly refreshFailed?: string };

const DENIED_LINE = 'This device may not read this file.';
const READ_ONLY_LINE = 'This device can look at this but not change it.';

/**
 * The last good reading of each panel, by daemon (its client) and project, kept OUTSIDE the panel so a phone folding the
 * panel (which unmounts its body) does not lose it. A reading is only ever found under the client and project it was read for.
 */
const lastGood = new WeakMap<object, Map<string, Summary>>();
const rememberedFor = (client: ProjectsClient, key: string): Summary | undefined => lastGood.get(client)?.get(key);
const remember = (client: ProjectsClient, key: string, summary: Summary | undefined): void => {
  const held = lastGood.get(client) ?? new Map<string, Summary>();
  lastGood.set(client, held);
  if (summary === undefined) held.delete(key);
  else held.set(key, summary);
};

/** A refusal for lack of a grant (the daemon answers 403): said as a sentence, and the old reading is not kept. */
const isDenied = (cause: unknown): boolean => (cause as { readonly status?: unknown } | null)?.status === 403;

/** Reads once per project and says the result; a failed re-read keeps the last good reading beside a short warning. */
function useReading(
  client: ProjectsClient,
  id: DomainFileId,
  projectId: string,
  load: (client: ProjectsClient, projectId: string) => Promise<Summary>,
  /** Bumped by the screen when a write to the files it shows settled (copied settings applied): the panel reads again, no remount. */
  reloadKey: number,
): Reading {
  const key = `${id}\u0000${projectId}`;
  const [reading, setReading] = useState<Reading>(() => {
    const held = rememberedFor(client, key);
    return held === undefined ? { phase: 'reading' } : { phase: 'ready', summary: held };
  });
  const latest = useRef(load);
  latest.current = load;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reloadKey` is not read here; a new one is the screen saying the files changed, so read again
  useEffect(() => {
    let stale = false;
    const held = rememberedFor(client, key);
    setReading(held === undefined ? { phase: 'reading' } : { phase: 'ready', summary: held });
    latest.current(client, projectId).then(
      summary => {
        // A read that a newer one replaced must not put its older answer back in the cache.
        if (stale) return;
        remember(client, key, summary);
        setReading({ phase: 'ready', summary });
      },
      (cause: unknown) => {
        if (stale) return;
        if (isDenied(cause)) {
          remember(client, key, undefined);
          setReading({ phase: 'denied' });
          return;
        }
        const message = reasonOf(cause);
        setReading(
          held === undefined ? { phase: 'failed', message } : { phase: 'ready', summary: held, refreshFailed: message },
        );
      },
    );
    return () => {
      stale = true;
    };
  }, [client, key, projectId, reloadKey]);
  return reading;
}

/** Whether this device may change what a route changes, else the sentence that says why not (the app's one grant helper). */
function useMayChange(route: string): { readonly may: boolean; readonly why: string } {
  const place = useViewPlace();
  if (place === null) return { may: true, why: '' };
  const state = controlState(place.authorityOf(route));
  return state.shown && state.enabled ? { may: true, why: '' } : { may: false, why: state.note ?? READ_ONLY_LINE };
}

function FileLine({ id, projectId }: { readonly id: DomainFileId; readonly projectId: string }) {
  return (
    <p className="m-0 min-w-0 break-words text-meta text-muted" data-domain-file={id}>
      File: <code className="font-mono">{DOMAIN_FILES[id].file(projectId)}</code>
    </p>
  );
}

function SummaryLine({ id, reading }: { readonly id: DomainFileId; readonly reading: Reading }) {
  if (reading.phase === 'reading') return <Loading kind="bar" label={`Reading ${DOMAIN_FILES[id].title}…`} />;
  if (reading.phase === 'denied')
    return (
      <p className="m-0 text-meta text-muted" role="status" data-domain-denied={id}>
        {DENIED_LINE}
      </p>
    );
  if (reading.phase === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status" data-domain-failed={id}>
        Could not read it: {reading.message}
      </p>
    );
  return (
    <>
      <p
        className={reading.summary.tone === 'ok' ? 'm-0 text-ui text-fg' : 'm-0 text-ui text-warn'}
        role={reading.summary.tone === 'ok' ? undefined : 'status'}
        data-domain-summary={id}
        data-domain-tone={reading.summary.tone}
      >
        {reading.summary.line}
      </p>
      {reading.refreshFailed !== undefined && (
        <p className="m-0 text-2xs text-warn" role="status" data-domain-stale={id}>
          Couldn’t refresh: {reading.refreshFailed}
        </p>
      )}
    </>
  );
}

function Frame({ id, projectId, children }: { id: DomainFileId; projectId: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-sm" data-domain-panel={id}>
      <FileLine id={id} projectId={projectId} />
      {children}
      <p className="m-0 text-2xs text-faint">{OWNER_LINE}</p>
    </div>
  );
}

/** A domain whose file is changed as a file: the reading, and where else it can be changed. */
function FileOnlyPanel({
  client,
  id,
  projectId,
  load,
  reloadKey,
}: {
  client: ProjectsClient;
  id: DomainFileId;
  projectId: string;
  load: (client: ProjectsClient, projectId: string) => Promise<Summary>;
  reloadKey: number;
}) {
  const reading = useReading(client, id, projectId, load, reloadKey);
  return (
    <Frame id={id} projectId={projectId}>
      <SummaryLine id={id} reading={reading} />
      <p className="m-0 text-meta text-muted" data-domain-editor="file">
        {FILE_ONLY_LINE}
      </p>
    </Frame>
  );
}

const loadLoops = async (client: ProjectsClient, projectId: string): Promise<Summary> =>
  loopsSummary(await readLoopsFile(client, projectId));
const loadTools = async (client: ProjectsClient, projectId: string): Promise<Summary> =>
  toolsSummary(await readToolsView(client, projectId));
const loadPulls = async (client: ProjectsClient, projectId: string): Promise<Summary> =>
  pullsSummary(await readWatchRow(client, projectId));

export function LoopsFilePanel({
  client,
  projectId,
  reloadKey = 0,
}: {
  client: ProjectsClient;
  projectId: string;
  reloadKey?: number;
}) {
  return <FileOnlyPanel client={client} id="loops" projectId={projectId} load={loadLoops} reloadKey={reloadKey} />;
}

export function ToolsFilePanel({
  client,
  projectId,
  reloadKey = 0,
}: {
  client: ProjectsClient;
  projectId: string;
  reloadKey?: number;
}) {
  return <FileOnlyPanel client={client} id="tools" projectId={projectId} load={loadTools} reloadKey={reloadKey} />;
}

const PATCH_WATCH = 'PATCH /v1/pulls/watch/:project';
const PUT_SWITCH = 'PUT /v1/board/projects/:projectId/switch';
const GET_SWITCH = 'GET /v1/board/projects/:projectId/switch';

export function PullsFilePanel({
  client,
  daemon,
  projectId,
  onNavigate,
  reloadKey = 0,
}: {
  client: ProjectsClient;
  daemon: string;
  projectId: string;
  onNavigate: (to: string) => void;
  reloadKey?: number;
}) {
  const reading = useReading(client, 'pulls', projectId, loadPulls, reloadKey);
  const change = useMayChange(PATCH_WATCH);
  return (
    <Frame id="pulls" projectId={projectId}>
      <SummaryLine id="pulls" reading={reading} />
      {change.may && reading.phase !== 'denied' ? (
        <Button
          variant="outline"
          className="min-h-control justify-self-start"
          onClick={() => onNavigate(pullsScreenPath(daemon))}
          data-domain-editor="screen"
        >
          <ExternalLink size={14} aria-hidden="true" /> Change in PRs &amp; CI
        </Button>
      ) : (
        <p className="m-0 text-meta text-muted" data-domain-read-only="pulls">
          {change.may ? READ_ONLY_LINE : change.why}
        </p>
      )}
    </Frame>
  );
}

const BoardSwitchAnswerSchema = z.object({ on: z.boolean(), setBy: z.enum(['default', 'owner']) });

const loadBoard = async (client: ProjectsClient, projectId: string): Promise<Summary> => {
  const state = BoardSwitchAnswerSchema.parse(await client.call(GET_SWITCH, { params: { projectId }, quiet: true }));
  return {
    tone: 'ok',
    line: `${state.on ? 'Ferrets here keep a task for their work.' : 'Ferrets here make no task unless asked.'} ${switchProvenance(state)}`,
  };
};

/** The board switch as a reading only, for a device that may not set it. */
function BoardReading({ client, projectId, why }: { client: ProjectsClient; projectId: string; why: string }) {
  const reading = useReading(client, 'board', projectId, loadBoard, 0);
  return (
    <div className="grid gap-xs" data-domain-read-only="board">
      <SummaryLine id="board" reading={reading} />
      <p className="m-0 text-meta text-muted">{why}</p>
    </div>
  );
}

export function BoardFilePanel({ client, projectId }: { client: ProjectsClient; projectId: string }) {
  const change = useMayChange(PUT_SWITCH);
  return (
    <Frame id="board" projectId={projectId}>
      {change.may ? (
        <div data-domain-editor="embedded">
          <ProjectBoardSwitch client={client} projectId={projectId} />
        </div>
      ) : (
        <BoardReading client={client} projectId={projectId} why={change.why} />
      )}
    </Frame>
  );
}
