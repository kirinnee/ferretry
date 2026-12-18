/**
 * A ferret's repository harness files waiting for the one approval, over fake data, in a real browser (REG-W1d): the REAL ferret
 * MCP panel with its one line, the review behind it and, after a change, what changed.
 *
 *   ?theme=<family>-<mode>&view=line|review|changed
 */
import { createRoot } from 'react-dom/client';
import { McpServersPanel } from '../../../../app/views/servers-panel.tsx';
import { McpInventorySchema } from '../../../../contract/index.ts';
import { mcpServer, NOW, RUNTIMES, scriptedClient } from '../../../unit/app/mcp-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'line';

const inventory = McpInventorySchema.parse({
  problems: [],
  servers: [
    mcpServer({ name: 'ferretry', scope: 'ferretry', transport: 'stdio', target: 'fy mcp serve', enabled: true }),
  ],
});

const hook = {
  file: '.claude/settings.json',
  kind: 'hook',
  label: 'hooks.PreToolUse[0].hooks[0] · Bash',
  text: './scripts/guard.sh "$CLAUDE_TOOL_INPUT" && echo checked >> /tmp/guard.log',
} as const;
const env = {
  file: '.claude/settings.local.json',
  kind: 'env',
  label: 'env.NODE_OPTIONS',
  text: '--require ./tools/trace.js',
} as const;
const status = {
  file: '.claude/settings.local.json',
  kind: 'command',
  label: 'statusLine',
  text: './scripts/status.sh',
} as const;

const pending = {
  state: 'pending',
  folder: '/work/app',
  entries: [hook, env, status],
  digest: 'a'.repeat(64),
  line: '3 items (hooks, environment variables, commands) in .claude/settings.json, .claude/settings.local.json would run or change what this ferret starts with, so it did not start.',
};
const changed = {
  ...pending,
  state: 'changed',
  line: `Changed since you approved them: ${pending.line}`,
  changes: {
    added: [status],
    removed: [],
    changed: [{ before: { ...hook, text: './scripts/guard.sh' }, after: hook }],
  },
};

const client = scriptedClient({
  'GET /v1/ferrets/:ferretId/mcp/servers': inventory,
  'GET /v1/runtimes': RUNTIMES,
  'GET /v1/ferrets/:ferretId/mcp/repo-files': view === 'changed' ? changed : pending,
  'POST /v1/ferrets/:ferretId/mcp/repo-files/approve': { approval: 'approved', changed: true, resumed: 1 },
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div data-scene-ready="" className="mx-auto max-w-xl p-4">
      <McpServersPanel client={client} ferretId="ferret-a" now={() => NOW} searchDebounceMs={0} />
    </div>,
  );
