/**
 * A def's `notes`: a key a file may still NAME (so it is never refused) that nothing acts on yet. A file that checks stays in
 * effect as written, and `fy config check` reads each sentence as a warning located on that file.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { defineConfig } from '../../../contract/index.ts';
import { evaluateConfig } from '../../../host/config/evaluate.ts';

const def = defineConfig({
  file: 'moves.yaml',
  schema: z.strictObject({ when: z.array(z.string()).default([]) }),
  axis: 'configure',
  loosens: () => [],
  notes: written =>
    (written as { when?: unknown } | undefined)?.when instanceof Array &&
    (written as { when: string[] }).when.includes('dormant')
      ? ['when names "dormant", which is not active yet']
      : [],
});

const evaluate = (text: string, notes = def) =>
  evaluateConfig({
    def: notes,
    path: 'moves.yaml',
    disk: { kind: 'text', text },
    accepted: undefined,
    digest: value => `sha:${value.length}`,
    binary: 'fy',
  });

describe('a config def that says a key is not active yet', () => {
  test('keeps the file in effect and warns, locating the sentence on the file', () => {
    const evaluated = evaluate('when: [dormant, live]\n');

    expect(evaluated.state).toBe('ok');
    expect(evaluated.value).toEqual({ when: ['dormant', 'live'] });
    expect(evaluated.issues).toEqual([
      expect.objectContaining({
        path: 'moves.yaml',
        severity: 'warning',
        message: 'when names "dormant", which is not active yet',
      }),
    ]);
  });

  test('says nothing for a file that does not name it, and nothing for an empty file (defaults never warn)', () => {
    expect(evaluate('when: [live]\n').issues).toEqual([]);
    expect(evaluate('{}\n').issues).toEqual([]);
  });

  test('a notes function that throws never refuses the file', () => {
    const broken = defineConfig({
      file: 'moves.yaml',
      schema: z.strictObject({ when: z.array(z.string()).default([]) }),
      axis: 'configure',
      loosens: () => [],
      notes: () => {
        throw new Error('boom');
      },
    });

    const evaluated = evaluate('when: [dormant]\n', broken);

    expect(evaluated.state).toBe('ok');
    expect(evaluated.issues).toEqual([]);
  });
});
