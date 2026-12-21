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
import type { McpScreensChange } from '@ferretry/plugin-mcp/contract';
import { useMcpAppScope } from '../../../../app/chat/mcp-app-scope.ts';
import { McpAppMountScope, type McpAppMountContext } from '../../../../app/render/mcp-app-mount.tsx';

interface Config {
  /** The transcript log text. */
  readonly log: string;
  /** What `conversation.yaml` says. */
  readonly screensOn: boolean;
  /** The state the kernel reports for that file (`ok`; `pending` while an edit of it is held). */
  readonly unavailable?: boolean;
  readonly unreviewed?: boolean;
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
      /** The note the composer would show beside delivered words. */
      note: string | null;
      sent: number;
      show(config: Config): void;
      setStatus(status: string): void;
      changeScreens(on: boolean, removePin?: boolean, unreadable?: boolean): void;
      notifyChange(change: McpScreensChange): void;
      scope(): McpAppMountContext | undefined;
    };
  }
}

const calls: Recorded[] = [];
let root: Root | null = null;
let current: Config | null = null;
let latest: McpAppMountContext | undefined;
let refuseScreen = false;
let screenRevision = 0;
let otherRevision = 0;
let otherScreensOff = false;
const listeners = new Set<(change: McpScreensChange) => void>();

const client = {
  subscribe: (_event: unknown, receive: (payload: never) => void) => {
    const notify = (change: McpScreensChange) => receive(change as never);
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  },
  call: (async (key: string, init?: { params?: unknown; body?: unknown }) => {
    calls.push({
      key,
      ...(init?.params === undefined ? {} : { params: init.params }),
      ...(init?.body === undefined ? {} : { body: init.body }),
    });
    if (key === 'GET /v1/mcp/screens/status') {
      if (current?.unavailable) throw new Error('screen state unavailable');
      return {
        servers: [
          {
            server: 'chart',
            serverId: '1'.repeat(64),
            revision: screenRevision.toString(16).padStart(16, '0'),
            on: current?.screensOn === true,
            approved: current?.unreviewed !== true,
          },
          {
            server: 'other',
            serverId: '2'.repeat(64),
            revision: otherRevision.toString(16).padStart(16, '0'),
            on: current?.screensOn === true && !otherScreensOff,
            approved: true,
          },
        ],
      };
    }
    if (key === 'GET /v1/ferrets/:ferretId/apps/:sha256') {
      if (refuseScreen)
        throw Object.assign(new Error('This screen is not the one you approved.'), { code: 'mcp_screen_refused' });
      return { html: current?.html ?? '' };
    }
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
/**
 * The scene's stand-in for the composer's box: a real textarea that SENDS on Enter (counted in `sent`), so that where the
 * focus is decides whether a key sends. Its registry entry mirrors the real composer's contract: a plain delivery focuses it,
 * `{ focus: false }` leaves focus and caret alone.
 */
const field = document.createElement('textarea');
field.id = 'composer';
field.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    window.__mount.sent += 1;
  }
});
document.body.prepend(field);
registerComposerQuoteTarget({
  daemonId: 'daemon-1',
  draft: () => box.draft,
  ferretId: 'ferret-1',
  replaceDraft: (next, options) => {
    box.draft = next;
    field.value = next;
    window.__mount.draft = next;
    if (options?.focus !== false) field.focus();
    window.__mount.note = options?.note ?? null;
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
  note: null,
  scope: () => latest,
  sent: 0,
  changeScreens(on, removePin = false, unreadable = false) {
    if (current !== null) current = { ...current, screensOn: on, unavailable: unreadable };
    refuseScreen = removePin;
    screenRevision++;
    for (const notify of listeners) notify({ serverId: '1'.repeat(64) });
  },
  notifyChange(change) {
    if ('serverId' in change && change.serverId === '2'.repeat(64)) {
      otherScreensOff = true;
      otherRevision++;
    }
    for (const notify of listeners) notify(change);
  },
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
    refuseScreen = false;
    screenRevision = 0;
    otherRevision = 0;
    otherScreensOff = false;
    status = config.status ?? 'running';
    render();
  },
};
