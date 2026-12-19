import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as barrel from '../../contract/index.ts';

/**
 * The barrel (`contract/index.ts`) is THIN: the agenda snapshot and its pure helpers, nothing of the v1 API. The v1 port,
 * its events, the source hook and the draft/answer schemas were deleted with the v4 engine (A1b-2); AsksApi lives in
 * `contract/v2`. This fails if any of them comes back through the barrel.
 */
const V1_API = [
  'AsksApi',
  'AsksPort',
  'AskSources',
  'AskSourceSpec',
  'AsksChanged',
  'AskAnswered',
  'AskOwnerChats',
  'AsksConfigFile',
  'AskVersionsFiles',
  'AsksFile',
  'AnswersFile',
  'AskHistoryFile',
  'AskDraftSchema',
  'AskAnswerSchema',
  'AskSummarySchema',
  'AskOwnerActionSchema',
  'AskOwnerActionError',
  'AskRefusedError',
  'FakeAsks',
];

test('the barrel exports none of the v1 API', () => {
  for (const name of V1_API) expect(Object.hasOwn(barrel, name)).toBe(false);
});

test('the barrel file defines no port, event, hook, state or config of its own', () => {
  const source = readFileSync(new URL('../../contract/index.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/\bdefine(Port|Event|Hook|State|Config)\b\s*\(/u);
});

test('the barrel source declares none of the v1 API as a type or interface either', () => {
  const source = readFileSync(new URL('../../contract/index.ts', import.meta.url), 'utf8');
  // `Object.hasOwn` sees runtime values only: a re-added `export type AsksApi` would not show there.
  for (const name of V1_API) expect(source).not.toMatch(new RegExp(`export\\s+(type|interface)\\s+${name}\\b`, 'u'));
});
