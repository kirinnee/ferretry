import { expect, test } from 'bun:test';
import { holdsSecretReference, optionalSecretReferenceOf, secretReferenceNamesIn } from '../../src/secret-reference.ts';

test('the shared reference scanner follows the resolver grammar through nested values', () => {
  expect([
    ...secretReferenceNamesIn({
      env: { REQUIRED: 'Bearer ${secret:SYNTHETIC_A}', OPTIONAL: '${secret?:SYNTHETIC_B}' },
      nested: [null, 1, '${secret?:SYNTHETIC_B}', { label: '${secret:SYNTHETIC_C}' }],
    }),
  ]).toEqual(['SYNTHETIC_A', 'SYNTHETIC_B', 'SYNTHETIC_C']);
});

test('optional references and holdsSecretReference agree with the child resolver, including bounds', () => {
  for (const name of ['A', 'SYNTHETIC_9', 'A'.repeat(64)]) {
    const optional = `\${secret?:${name}}`;
    expect(optionalSecretReferenceOf(optional)).toBe(name);
    expect([...secretReferenceNamesIn(optional)]).toEqual([name]);
    expect(holdsSecretReference(optional)).toBe(true);
    expect(holdsSecretReference(`Bearer \${secret:${name}}`)).toBe(true);
  }
  for (const text of [
    '${secret?:lower}',
    '${secret?:9BAD}',
    '${secret?:}',
    `\${secret?:${'A'.repeat(65)}}`,
    'prefix ${secret?:SYNTHETIC_A}',
    '${secret?:SYNTHETIC_A} suffix',
    '${SECRET?:SYNTHETIC_A}',
  ]) {
    expect(optionalSecretReferenceOf(text)).toBeUndefined();
    expect([...secretReferenceNamesIn(text)]).toEqual([]);
    expect(holdsSecretReference(text)).toBe(false);
  }
});
