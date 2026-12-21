/**
 * "STORED, NOT ON", on top of Settings › MCP servers: servers this machine keeps that no ferret gets. A row opens on what
 * it would run, in full, and who should get it; nothing is turned on until the button under both. A link
 * (`?stored=<name>`) scrolls to its row and opens nothing.
 */
import { Button, revealHidden } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { McpStoredList, McpStoredServer } from '../../contract/stored.ts';
import { type McpClient, setStoredMcpServer } from '../lib/client.ts';
import { isOn, linkSentence, storedRuns, storedVariables, turnedOnSentence } from '../lib/stored-model.ts';
import { EVERY_FERRET, type Who, WhoChoice } from './who-choice.tsx';

export type StoredRead =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'ready'; readonly value: McpStoredList };

export interface McpStoredSectionProps {
  readonly client: McpClient;
  readonly read: StoredRead;
  readonly canChange: boolean;
  /** The server a link named. */
  readonly linked?: string;
  /** What the last change did, in a sentence. */
  readonly note: string;
  readonly onNote: (note: string) => void;
  readonly onChanged: () => void;
  readonly onRetry: () => void;
}

const sentenceOf = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message.trim() : '';
  return said === '' ? 'This machine did not answer.' : said;
};

function StoredRow({
  client,
  server,
  profiles,
  canChange,
  linked,
  onDone,
  onChanged,
}: {
  readonly client: McpClient;
  readonly server: McpStoredServer;
  readonly profiles: readonly string[];
  readonly canChange: boolean;
  readonly linked: boolean;
  readonly onDone: (note: string) => void;
  readonly onChanged: () => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<Who>(EVERY_FERRET);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (linked) row.current?.scrollIntoView?.({ block: 'center' });
  }, [linked]);

  const some = profiles.length > 0 && who.layer === 'some';
  const needsProfile = some && who.profiles.length === 0;
  const turnOn = async (): Promise<void> => {
    setBusy(true);
    setProblem('');
    try {
      const used = await setStoredMcpServer(
        client,
        server.name,
        some ? { etag: server.etag, profiles: [...who.profiles] } : { etag: server.etag, everywhere: true },
      );
      onDone(turnedOnSentence(used));
      onChanged();
    } catch (cause) {
      setProblem(sentenceOf(cause));
      // A changed server is shown again as it is now.
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <li ref={row} className="fy-mcp-stored-row" data-mcp-stored-row={server.name} data-linked={linked || undefined}>
      <div className="fy-mcp-stored-head">
        <div className="min-w-0">
          <p className="fy-mcp-stored-name">{server.name}</p>
          {server.origin === undefined ? null : <p className="fy-mcp-stored-quiet">{revealHidden(server.origin)}</p>}
        </div>
        {!canChange || open || server.blocked !== undefined ? null : (
          <Button size="sm" onClick={() => setOpen(true)} data-mcp-turn-on={server.name}>
            Turn on…
          </Button>
        )}
      </div>
      {server.blocked === undefined ? null : <p className="fy-mcp-stored-quiet">{server.blocked}</p>}
      {open ? (
        <div className="fy-mcp-stored-open">
          <code className="fy-mcp-stored-runs">{storedRuns(server)}</code>
          {storedVariables(server).map(variable => (
            <code key={variable} className="fy-mcp-stored-runs">
              {variable}
            </code>
          ))}
          <WhoChoice name={server.name} profiles={profiles} who={who} onChange={setWho} />
          <div className="fy-mcp-stored-acts">
            <Button variant="primary" busy={busy} disabled={needsProfile} onClick={() => void turnOn()}>
              {needsProfile ? 'Pick a profile' : 'Turn on'}
            </Button>
            <Button variant="quiet" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {problem === '' ? null : (
        <p role="alert" className="fy-mcp-stored-problem">
          {problem}
        </p>
      )}
    </li>
  );
}

export function McpStoredSection({
  client,
  read,
  canChange,
  linked,
  note,
  onNote,
  onChanged,
  onRetry,
}: McpStoredSectionProps): ReactNode {
  if (read.kind === 'loading') return <p className="fy-mcp-stored-quiet">Reading stored servers…</p>;
  if (read.kind === 'failed')
    return (
      <div className="fy-mcp-stored-head">
        <p role="alert" className="fy-mcp-stored-problem">
          Stored servers could not be read: {read.reason}
        </p>
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  const { servers, profiles, runtimes } = read.value;
  const waiting = servers.filter(server => !isOn(server));
  const said = linked === undefined ? undefined : linkSentence(linked, servers);
  if (waiting.length === 0 && note === '' && said === undefined) return null;
  return (
    <section aria-label="Stored, not on" className="fy-mcp-stored" data-mcp-stored="">
      {waiting.length === 0 ? null : (
        <>
          <h3 className="fy-mcp-stored-title">Stored, not on</h3>
          {runtimes ? null : (
            <p className="fy-mcp-stored-quiet">Runtimes is off, so no ferret can use a server until it is on.</p>
          )}
          {canChange ? null : <p className="fy-mcp-stored-quiet">This device may not turn servers on or off.</p>}
          <ul className="fy-mcp-stored-list">
            {waiting.map(server => (
              <StoredRow
                key={`${server.name}:${server.etag}`}
                client={client}
                server={server}
                profiles={profiles}
                canChange={canChange}
                linked={server.name === linked}
                onDone={onNote}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </>
      )}
      {said === undefined || note !== '' ? null : <p className="fy-mcp-stored-quiet">{said}</p>}
      {note === '' ? null : (
        <p role="status" className="fy-mcp-stored-note">
          {note}
        </p>
      )}
    </section>
  );
}
