/**
 * Settings › MCP › Trusted repositories: every approval of a repository's own MCP servers, by scope (this branch, every
 * branch and worktree of a repository, a GitHub organization), with the servers it covers; each can be narrowed or taken back
 * (docs/mcp-scopes.md › Trust scopes). Narrowing only ever tightens, so it applies at once; adding an organization is the
 * person's OK (the one Decide line below opens its Request) and is not done here.
 */
import { daemonOfClient } from '@ferretry/app';
import { Button, ContextNote, Loading, WaitsForYourOk } from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import type { McpTrustItem } from '../../contract/index.ts';
import { type McpClient, narrowMcpTrust, readMcpTrust, revokeMcpTrust } from '../lib/client.ts';
import { TRUST_NARROW_LABEL, trustItemRides, trustItemScope, trustItemState } from '../lib/trust-model.ts';

type Stage =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly items: readonly McpTrustItem[] }
  | { readonly kind: 'failed' };

export function McpTrustSection({ client, canChange }: { readonly client: McpClient; readonly canChange: boolean }) {
  const [stage, setStage] = useState<Stage>({ kind: 'reading' });
  const [note, setNote] = useState<string | undefined>();
  const read = useCallback(async (): Promise<void> => {
    try {
      setStage({ kind: 'ready', items: (await readMcpTrust(client)).items });
    } catch {
      setStage({ kind: 'failed' });
    }
  }, [client]);
  useEffect(() => {
    void read();
  }, [read]);

  const act = useCallback(
    async (work: () => Promise<unknown>): Promise<void> => {
      setNote(undefined);
      try {
        await work();
      } catch {
        setNote('That was not saved: this machine did not answer, or the approval is already gone.');
      }
      await read();
    },
    [read],
  );

  if (stage.kind === 'reading') return <Loading kind="page" label="Reading trusted repositories…" />;
  if (stage.kind === 'failed')
    return (
      <p className="m-0 break-words text-meta text-warn" data-mcp-trust-failed="">
        This machine did not say which repositories you trust.
      </p>
    );
  return (
    <section aria-label="Trusted repositories" className="flex min-w-0 flex-col gap-xs" data-mcp-trusted="">
      <h3 className="m-0 text-cell font-medium text-fg">Trusted repositories</h3>
      <p className="m-0 text-meta leading-base text-muted">
        A repository asks once, the first time a ferret works in it. These are the answers you gave, and how far each
        one reaches. A server runs only as you approved it: one that is added or changed asks again. Riding on trust
        only means an approved server also runs on the repository’s other branches and worktrees.
      </p>
      <WaitsForYourOk daemon={daemonOfClient(client)} file="mcp-trust.yaml" onAnswered={() => void read()} />
      {note === undefined ? null : (
        <p className="m-0 break-words text-meta text-warn" data-mcp-trust-note="" role="status">
          {note}
        </p>
      )}
      {stage.items.length === 0 ? (
        <ContextNote>You have not trusted any repository yet.</ContextNote>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0" data-mcp-trust-list="">
          {stage.items.map(item => (
            <li
              key={item.id}
              className="flex min-w-0 flex-col gap-1 border-b border-border-soft py-xs"
              data-mcp-trust-item={item.scope}
            >
              <span className="min-w-0 break-all font-mono text-cell text-fg" data-mcp-trust-label="">
                {item.label}
              </span>
              <span className="text-meta text-muted" data-mcp-trust-scope-text="">
                {trustItemScope(item)}
                {` · ${trustItemRides(item)}`}
              </span>
              {item.servers.length === 0 ? null : (
                <span className="break-words font-mono text-2xs text-faint" data-mcp-trust-servers="">
                  {item.servers.join(' · ')}
                </span>
              )}
              {item.placeOnly === undefined || item.placeOnly.length === 0 ? null : (
                <span className="break-words text-meta text-muted" data-mcp-trust-place-only="">
                  Runs a program in this folder, so good only where you approved it: {item.placeOnly.join(', ')}
                </span>
              )}
              {trustItemState(item) === undefined ? null : (
                <span className="text-meta text-warn" data-mcp-trust-state="">
                  {trustItemState(item)}
                </span>
              )}
              {canChange ? (
                <span className="flex flex-wrap gap-xs">
                  {item.narrow.map(to => (
                    <Button
                      key={to}
                      type="button"
                      size="sm"
                      data-mcp-trust-narrow={to}
                      onClick={() => void act(() => narrowMcpTrust(client, item.id, to))}
                    >
                      {TRUST_NARROW_LABEL[to]}
                    </Button>
                  ))}
                  <Button
                    type="button"
                    size="sm"
                    data-mcp-trust-revoke=""
                    onClick={() => void act(() => revokeMcpTrust(client, item.id))}
                  >
                    Stop trusting
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
