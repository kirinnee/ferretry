import { expect, test } from 'bun:test';
import type { ImportEdge } from '../lib/imports.ts';
import { refusal } from '../../validate/context-imports.ts';

const pkg = { name: '@ferretry/plugin-codex', id: 'codex', kind: 'plugin' } as never;
const edge = (specifier: string, over: Partial<ImportEdge> = {}): ImportEdge =>
  ({
    from: '/repo/packages/plugins/codex/daemon/lib/app-server/events.ts',
    fromPkg: pkg,
    fromArea: 'daemon',
    specifier,
    line: 1,
    typeOnly: true,
    kind: 'import',
    toPkg: pkg,
    toArea: 'generated',
    ...over,
  }) as ImportEdge;

const types = '../../../contract/app-server/generated/0.174.0/index.ts';

test('a half may import the types its own contract keeps in a generated folder, type-only', () => {
  expect(refusal(edge(types))).toBeUndefined();
  expect(refusal(edge('../../../contract/app-server/generated/0.174.0/v2/QueuedSubmission.ts'))).toBeUndefined();
  expect(refusal(edge(types, { fromArea: 'app' }))).toBeUndefined();
});

test('a value import of them, or of any other generated folder, is still refused', () => {
  expect(refusal(edge(types, { typeOnly: false }))).toContain('daemon half imports its own generated files');
  expect(refusal(edge('../generated/features.ts'))).toBeDefined();
  expect(refusal(edge('../../../daemon/generated/other.ts'))).toBeDefined();
  expect(refusal(edge('../../../manifest/generated/actions.ts'))).toBeDefined();
});

test("another package's generated folder is not reached this way", () => {
  expect(
    refusal(
      edge('../../../../board/contract/app-server/generated/0.1/index.ts', {
        toPkg: { name: '@ferretry/plugin-board', id: 'board', kind: 'plugin' } as never,
      }),
    ),
  ).toBeDefined();
});
