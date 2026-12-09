/**
 * The browser entry for the MCP Apps MOUNT evidence: the chat's real rows. A transcript LOG (the text the daemon serves) goes
 * through the real `transcriptEntriesFromLog`, the real `ToolGroup` draws its rows, and the real `useMcpAppScope` gives them
 * the run, the grants, the ports and the Settings › MCP switch — over a scripted daemon client that records every route it is
 * asked. The composer is the real draft registry, and there is no send of any kind in this scene.
 *
 * Built in a child process (`support/build-mcp-app-scene.ts --entry mcp-app-mount-scene`), never inside the test runner.
 */
import { registerComposerQuoteTarget } from '@ferretry/app';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { ToolGroup } from '../../../../app/chat/tool-group.tsx';
import { transcriptEntriesFromLog } from '../../../../app/chat/chat-refresh.ts';
import { useMcpAppScope } from '../../../../app/chat/mcp-app-scope.ts';
import { McpAppMountScope, type McpAppMountContext } from '../../../../app/render/mcp-app-mount.tsx';

interface Config {
  /** The transcript log text. */
  readonly log: string;
  /** What `conversation.yaml` says. */
  readonly config: string;
  /** What `GET …/apps/:sha256` serves. */
  readonly html: string;
  readonly status?: string;
}

interface Recorded {
  readonly key: string;
  readonly params?: unknown;
  readonly body?: unknown;
}

declare global {
  interface Window {
    __mount: {
      readonly calls: Recorded[];
      /** The composer box's draft, and how many times anything was sent (nothing can send in this scene). */
      draft: string;
      readonly sent: number;
      show(config: Config): void;
      setStatus(status: string): void;
      scope(): McpAppMountContext | undefined;
    };
  }
}

const calls: Recorded[] = [];
let root: Root | null = null;
let current: Config | null = null;
let latest: McpAppMountContext | undefined;

const client = {
  call: (async (key: string, init?: { params?: unknown; body?: unknown }) => {
    calls.push({
      key,
      ...(init?.params === undefined ? {} : { params: init.params }),
      ...(init?.body === undefined ? {} : { body: init.body }),
    });
    if (key === 'GET /v1/config/file')
      return { etag: 'e1', exists: true, path: 'conversation.yaml', text: current?.config ?? '' };
    if (key === 'GET /v1/ferrets/:ferretId/apps/:sha256') return { html: current?.html ?? '' };
    if (key === 'POST /v1/ferrets/:ferretId/apps/:sha256/call')
      return { result: { content: [{ text: 'called', type: 'text' }] }, tool: 'refresh' };
    throw new Error(`no route ${key}`);
  }) as never,
};

function Page({ config, status }: { readonly config: Config; readonly status: string }) {
  const scope = useMcpAppScope({ client, daemonId: 'daemon-1', ferretId: 'ferret-1', status });
  latest = scope;
  const entries = transcriptEntriesFromLog(config.log, Date.UTC(2026, 11, 9, 12, 0, 0));
  return (
    <McpAppMountScope.Provider value={scope}>
      {entries.map(entry =>
        entry.tools === undefined ? (
          <p data-row="text" key={entry.id}>
            {entry.text}
          </p>
        ) : (
          <ToolGroup calls={entry.tools} isLast={false} key={entry.id} live={false} />
        ),
      )}
    </McpAppMountScope.Provider>
  );
}

const box = { draft: 'typed first' };
registerComposerQuoteTarget({
  daemonId: 'daemon-1',
  draft: () => box.draft,
  ferretId: 'ferret-1',
  replaceDraft: next => {
    box.draft = next;
    window.__mount.draft = next;
  },
});

const render = (): void => {
  if (root === null || current === null) return;
  flushSync(() => root?.render(<Page config={current as Config} status={status} />));
};
let status = 'running';

window.__mount = {
  calls,
  draft: box.draft,
  scope: () => latest,
  sent: 0,
  setStatus(next) {
    status = next;
    render();
  },
  show(config) {
    const element = document.getElementById('root');
    if (element === null) throw new Error('no #root');
    root?.unmount();
    root = createRoot(element);
    current = config;
    status = config.status ?? 'running';
    render();
  },
};
