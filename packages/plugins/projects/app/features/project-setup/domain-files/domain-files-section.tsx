/**
 * THE OTHER DOMAINS' PANELS on a project's Settings screen: one body per domain that keeps a file for the project. Each
 * names the file, says in one line what it holds now, and then either draws its owner's own control (Board's switch) or
 * points at the owner's screen. Nothing here writes: the file stays its owner's.
 */
import { Button, Loading } from '@ferretry/app/ui';
import { ExternalLink } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type ProjectsClient, reasonOf } from '../../../lib/client.ts';
import { ProjectBoardSwitch } from '../../../views/project-board-switch.tsx';
import { readLoopsFile, readWatchRow } from './domain-files-api.ts';
import {
  DOMAIN_FILES,
  type DomainFileId,
  FILE_ONLY_LINE,
  loopsSummary,
  OWNER_LINE,
  pullsScreenPath,
  pullsSummary,
} from './domain-files-model.ts';

type Reading =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly line: string };

/** Reads once per project and says the result as one line; a failed read keeps the daemon's sentence. */
function useLine(load: (key: string) => Promise<string>, key: string): Reading {
  const [reading, setReading] = useState<Reading>({ phase: 'reading' });
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let stale = false;
    setReading({ phase: 'reading' });
    latest.current(key).then(
      line => !stale && setReading({ phase: 'ready', line }),
      (cause: unknown) => !stale && setReading({ phase: 'failed', message: reasonOf(cause) }),
    );
    return () => {
      stale = true;
    };
  }, [key]);
  return reading;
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
  if (reading.phase === 'failed')
    return (
      <p className="m-0 text-meta text-warn" role="status" data-domain-failed={id}>
        Could not read it: {reading.message}
      </p>
    );
  return (
    <p className="m-0 text-ui text-fg" data-domain-summary={id}>
      {reading.line}
    </p>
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

export function LoopsFilePanel({ client, projectId }: { client: ProjectsClient; projectId: string }) {
  const reading = useLine(async id => loopsSummary(await readLoopsFile(client, id)), projectId);
  return (
    <Frame id="loops" projectId={projectId}>
      <SummaryLine id="loops" reading={reading} />
      <p className="m-0 text-meta text-muted" data-domain-editor="file">
        {FILE_ONLY_LINE}
      </p>
    </Frame>
  );
}

export function PullsFilePanel({
  client,
  daemon,
  projectId,
  onNavigate,
}: {
  client: ProjectsClient;
  daemon: string;
  projectId: string;
  onNavigate: (to: string) => void;
}) {
  const reading = useLine(async id => pullsSummary(await readWatchRow(client, id)), projectId);
  return (
    <Frame id="pulls" projectId={projectId}>
      <SummaryLine id="pulls" reading={reading} />
      <Button
        variant="outline"
        className="min-h-control justify-self-start"
        onClick={() => onNavigate(pullsScreenPath(daemon))}
        data-domain-editor="screen"
      >
        <ExternalLink size={14} aria-hidden="true" /> Change in PRs &amp; CI
      </Button>
    </Frame>
  );
}

export function BoardFilePanel({ client, projectId }: { client: ProjectsClient; projectId: string }) {
  return (
    <Frame id="board" projectId={projectId}>
      <div data-domain-editor="embedded">
        <ProjectBoardSwitch client={client} projectId={projectId} />
      </div>
    </Frame>
  );
}
