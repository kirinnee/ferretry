import { describe, expect, test } from 'bun:test';
import {
  REGISTRY_PACKAGE_MAX_BYTES,
  RegistryPackageSchema,
  RegistryPublishedKindSchema,
  type RegistryPart,
} from '../../../contract/items/package.ts';

const parts = (): RegistryPart[] => [
  { id: 'program', kind: 'tools.program', name: 'gh', payload: { flake: 'nixpkgs#gh' } },
  {
    id: 'skill',
    kind: 'skills.folder',
    name: 'using-gh',
    payload: { files: [{ path: 'SKILL.md', content: 'Use gh.' }] },
  },
];

const input = () => ({
  source: {
    type: 'public' as const,
    url: 'https://example.invalid/items/gh',
    namespace: 'example/gh',
    revision: '1.0.0',
    signedByPerson: false as const,
  },
  pin: { digest: `sha256:${'0'.repeat(64)}`, size: 100, publishedAt: '2026-12-19T00:00:00.000Z' },
  license: 'MIT',
  parts: parts(),
});

describe('registry package wire', () => {
  test('keeps exact bytes and open provider keys for a program and its skill in one package', () => {
    // Arrange
    const subject = RegistryPackageSchema;
    const expected = input();
    // Act
    const actual = subject.parse(expected);
    // Assert
    expect(actual).toEqual(expected);
    expect(RegistryPublishedKindSchema.options).toEqual(['mcp', 'skill', 'tool', 'plugin']);
  });

  test('refuses duplicate part identities rather than dropping one', () => {
    // Arrange
    const subject = RegistryPackageSchema;
    const candidate = input();
    candidate.parts[1]!.id = candidate.parts[0]!.id;
    // Act
    const actual = subject.safeParse(candidate);
    // Assert
    expect(actual.success).toBe(false);
  });

  test('refuses non-JSON payload values before a provider can see them', () => {
    // Arrange
    const subject = RegistryPackageSchema;
    const candidate = input();
    const inputWithExecutable = { ...candidate, parts: [{ ...candidate.parts[0], payload: () => 'not data' }] };
    // Act
    const actual = subject.safeParse(inputWithExecutable);
    // Assert
    expect(actual.success).toBe(false);
  });

  test('bounds the whole package, including JSON escaping and metadata', () => {
    // Arrange
    const subject = RegistryPackageSchema;
    const candidate = input();
    candidate.parts[0]!.payload = { flake: '\u0000'.repeat(REGISTRY_PACKAGE_MAX_BYTES / 6) };
    // Act
    const actual = subject.safeParse(candidate);
    // Assert
    expect(actual.success).toBe(false);
  });

  test('keeps a signed registry origin distinct from an unsigned public list', () => {
    // Arrange
    const subject = RegistryPackageSchema;
    const candidate = {
      ...input(),
      source: {
        type: 'registry' as const,
        publisher: `fy_daemon_${'A'.repeat(43)}`,
        registryId: `cat_${'B'.repeat(22)}`,
        itemId: `itm_${'C'.repeat(22)}`,
        version: 1,
      },
    };
    // Act
    const actual = subject.parse(candidate);
    // Assert
    expect(actual).toEqual(candidate);
    expect(subject.safeParse({ ...input(), source: { ...input().source, signedByPerson: true } }).success).toBe(false);
  });

  test('refuses login material in a public source address', () => {
    // Arrange
    const subject = RegistryPackageSchema;
    const candidate = input();
    const address = new URL(candidate.source.url);
    address.username = 'example-user';
    address.password = ['not', 'a', 'credential'].join('-');
    candidate.source.url = address.href;
    // Act
    const actual = subject.safeParse(candidate);
    // Assert
    expect(actual.success).toBe(false);
  });
});
