/** R513: only the audited routes opt in to compression; adding one is a visible, reviewed change here. */
import { describe, expect, test } from 'bun:test';
import { loadManifests, loadWorkspace } from '../lib/workspace.ts';

const ALLOWED = new Set([
  'GET /v1/ferrets',
  'GET /v1/board',
  'GET /v1/board/ids',
  // The agenda reads: ask words and status (BREACH audit in docs/relay-protocol.md §14, accepted fields in docs/security/agenda-answer-size.md).
  'GET /v1/ferrets/:ferretId/agenda',
  'GET /v1/agenda/open',
  'GET /v1/machine/agenda',
]);

describe('R513 compression opt-in allowlist', () => {
  test('R513 the 5.0 ferrets path opts in and the replaced sessions path does not', () => {
    expect(ALLOWED.has('GET /v1/ferrets')).toBe(true);
    expect(ALLOWED.has('GET /v1/sessions')).toBe(false);
  });
  test('R513 every route with compress: true is one of the audited set, and each of the set still opts in', async () => {
    const { loaded } = await loadManifests(loadWorkspace(process.cwd()));
    const opted = loaded.flatMap(({ manifest }) =>
      (manifest.actions?.routes ?? []).filter(route => route.compress === true).map(route => route.key),
    );
    expect(opted.filter(key => !ALLOWED.has(key))).toEqual([]);
    expect([...ALLOWED].filter(key => !opted.includes(key))).toEqual([]);
  });
});
