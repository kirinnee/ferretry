import { afterAll, expect, test } from 'bun:test';
import { contextFor } from '../lib/check.ts';
import { check } from '../../validate/context-imports.ts';
import { fixture } from './fixture.ts';

const named = 'tests/integration/mcp-launch-restart.test.ts';
const entry = "import '@ferretry/plugin-mcp/daemon';\n";
const f = fixture([
  {
    id: 'codex',
    files: {
      [named]: entry,
      'tests/integration/other.test.ts': entry,
      'daemon/private.ts': entry,
      'tests/integration/private.test.ts': "import '../../../mcp/daemon/lib/private.ts';\n",
    },
  },
  { id: 'other', files: { [named]: entry } },
  { id: 'mcp', files: { 'daemon/lib/private.ts': 'export {};\n' } },
]);
afterAll(() => f.dispose());

test('only the exact Codex restart test may compose MCP; planted neighbors and private imports remain refused', async () => {
  const findings = await check.run(contextFor(f.root, { base: 'file:/nonexistent/ports-pending.json' }));
  const found = findings.map(finding => finding.where).join('\n');
  expect(found).not.toContain(`codex/${named}:`);
  for (const path of [
    'codex/tests/integration/other.test.ts',
    'codex/daemon/private.ts',
    'codex/tests/integration/private.test.ts',
    `other/${named}`,
  ])
    expect(found).toContain(`${path}:`);
  // Even the named proof cannot reach another MCP file.
  f.write(`packages/plugins/codex/${named}`, "import '../../../mcp/daemon/lib/private.ts';\n");
  const planted = await check.run(contextFor(f.root, { base: 'file:/nonexistent/ports-pending.json' }));
  expect(planted.some(finding => finding.where.includes(`codex/${named}:`))).toBe(true);
});
