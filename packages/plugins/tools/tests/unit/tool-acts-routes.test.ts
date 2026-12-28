import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

const ROUTES = ['GET /v1/tools/acts', 'POST /v1/tools/acts', 'POST /v1/tools/acts/take-back'] as const;

/** The rows, and the yes that lasts, are a person's: a ferret never reads the clusters in them, sets a row or takes another's yes back. */
describe('the routes of the rows of a tool with a login', () => {
  const declared = new Map(
    manifest.actions.routes.map(route => [route.key, route as unknown as Record<string, unknown>] as const),
  );

  test('all three are declared, for a person only (a ferret credential is refused by the Gate)', () => {
    for (const key of ROUTES) {
      expect(declared.has(key), key).toBe(true);
      expect(declared.get(key)?.caller, key).toBe('person');
      expect(declared.get(key)?.noStore, key).toBe(true);
    }
  });

  test('the reads need the use right of fleet, and a change or a take-back the configure right (a limited device holds only use)', () => {
    const right = (key: Parameters<typeof declared.get>[0]) =>
      declared.get(key)?.capability as { capability: string; axis: string } | undefined;
    expect(right('GET /v1/tools/acts')).toMatchObject({ capability: 'fleet', axis: 'use' });
    expect(right('POST /v1/tools/acts')).toMatchObject({ capability: 'fleet', axis: 'configure' });
    expect(right('POST /v1/tools/acts/take-back')).toMatchObject({ capability: 'fleet', axis: 'configure' });
  });

  test('a change is audited by its own name, and the read says what it carries', () => {
    const audit = (key: Parameters<typeof declared.get>[0]) => JSON.stringify(declared.get(key)?.audit);
    expect(audit('POST /v1/tools/acts')).toContain('tool-acts');
    expect(audit('POST /v1/tools/acts/take-back')).toContain('tool-acts-take-back');
    expect(JSON.stringify(declared.get('GET /v1/tools/acts')?.guard)).toContain('never a secret value');
  });
});
