/**
 * The browser entry for the MCP Apps evidence: the SHIPPED `McpAppHost` — real frame, real bridge, real sheets —
 * mounted with fake ports. The daemon, the transcript and the tool row do not change what the host does, so none of
 * them is here; what the ports do is recorded on `window.__mcp` for the test to read.
 *
 * Built in a child process (`support/build-mcp-app-scene.ts`), never inside the test runner, for the reason
 * `fy-render-integration-fixture.ts` gives.
 */
import { StrictMode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { McpAppGrants } from '../../../../app/render/mcp-app-bridge.ts';
import { McpAppHost, type McpAppHostProps } from '../../../../app/render/mcp-app-host.tsx';
import type { McpAppPorts } from '../../../../app/render/mcp-app-ports.ts';
import type { AppRef } from '../../../../app/render/mcp-app-wire.ts';

interface Config {
  readonly app: AppRef;
  readonly html: string;
  readonly toolInput?: Record<string, unknown>;
  readonly resultText?: string | null;
  readonly enabled?: boolean;
  /** The ferret's run id; default `run-1`. */
  readonly runId?: string;
  readonly deadlines?: McpAppHostProps['deadlines'];
  /** Make `fetchHtml` return this instead of `html` (a hash-mismatch case). */
  readonly serve?: string;
  readonly refusal?: string;
  readonly reviewHref?: string;
}

interface Log {
  readonly calls: unknown[];
  readonly drafts: unknown[];
  readonly opened: string[];
  fetched: number;
  grants: McpAppGrants;
}

declare global {
  interface Window {
    __mcp: {
      readonly log: Log;
      mount(config: Config): void;
      unmount(): void;
      stop(): void;
      /** Whether "allow this tool" is still remembered for the mounted app's run. */
      held(tool: string): boolean;
      rerun(runId: string): void;
    };
  }
}

const log: Log = { calls: [], drafts: [], fetched: 0, grants: new McpAppGrants(), opened: [] };
let root: Root | null = null;
let lastConfig: Config | null = null;

const render = (config: Config, active: boolean, runId = config.runId ?? 'run-1'): void => {
  const ports: McpAppPorts = {
    async call(_app, request) {
      log.calls.push(request);
      return { content: [{ text: `called ${request.method}`, type: 'text' }] };
    },
    draft: draft => void log.drafts.push(draft),
    async fetchHtml() {
      log.fetched += 1;
      if (config.refusal !== undefined) throw Object.assign(new Error(config.refusal), { code: 'mcp_screen_refused' });
      return config.serve ?? config.html;
    },
    openLink: url => void log.opened.push(url),
  };
  root?.render(
    <StrictMode>
      <McpAppHost
        app={config.app}
        appName="Chart"
        deadlines={config.deadlines}
        enabled={config.enabled ?? true}
        reviewHref={config.reviewHref}
        ferretActive={active}
        ferretId="ferret-1"
        runId={runId}
        grants={log.grants}
        ports={ports}
        resultText={config.resultText ?? 'The chart has three bars.'}
        scheme="dark"
        toolInput={config.toolInput ?? { quarter: 'Q3' }}
      />
    </StrictMode>,
  );
};

window.__mcp = {
  log,
  mount(config) {
    const element = document.getElementById('root');
    if (element === null) throw new Error('no #root');
    root?.unmount();
    root = createRoot(element);
    lastConfig = config;
    render(config, true);
  },
  rerun(runId) {
    // Flushed at once, like `stop`: the next call must meet the new run, not race the render that carries it (a loaded CI runner lost that race).
    const config = lastConfig;
    if (config !== null) flushSync(() => render(config, true, runId));
  },
  // Flushed at once, so the stop's clear has run before the test's next step.
  stop() {
    const config = lastConfig;
    if (config !== null) flushSync(() => render(config, false, config.runId ?? 'run-1'));
  },
  held(tool) {
    const config = lastConfig;
    if (config === null) return false;
    return log.grants.has(
      { ferretId: 'ferret-1', runId: config.runId ?? 'run-1', serverDigest: config.app.serverDigest ?? '' },
      tool,
    );
  },
  unmount() {
    root?.unmount();
    root = null;
  },
};
