import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import { refusal } from '../../validate/context-imports.ts';

const pkg = (name: string) => ({ name, id: name, kind: 'plugin' }) as never;
const edge = (from: string, specifier: string, fromPkg = 'fy'): ImportEdge =>
  ({
    from,
    fromPkg: pkg(fromPkg),
    fromArea: 'other',
    specifier,
    line: 1,
    typeOnly: false,
    kind: 'dynamic',
    toPkg: pkg('@ferretry/plugin-ferretry-harness'),
    toArea: 'other',
  }) as ImportEdge;

const acp = '/repo/packages/cli/bin/acp.ts';

test('fy acp may import the harness agent entry and its contract, and only from its slim root', () => {
  expect(refusal(edge(acp, '@ferretry/plugin-ferretry-harness/agent'))).toBeUndefined();
  expect(refusal(edge(acp, '@ferretry/plugin-ferretry-harness/contract'))).toBeUndefined();
  expect(refusal(edge(acp, '@ferretry/plugin-ferretry-harness/daemon'))).toBeDefined();
  expect(refusal(edge(acp, '@ferretry/plugin-ferretry-harness/agent/tools'))).toBeDefined();
  expect(refusal(edge('/repo/packages/cli/bin/fy.ts', '@ferretry/plugin-ferretry-harness/agent'))).toBeDefined();
  expect(refusal(edge('/repo/packages/cli/bin/mcp-serve.ts', '@ferretry/plugin-ferretry-harness/agent'))).toBeDefined();
});
