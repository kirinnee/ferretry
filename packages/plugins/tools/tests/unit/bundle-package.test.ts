import { describe, expect, test } from 'bun:test';
import {
  ToolBundleSchema,
  bundleFingerprint,
  bundlePlaceholders,
  bundleReview,
} from '../../daemon/lib/bundle/package.ts';
import { manifest, skill } from './support.ts';

const member = (name = 'aws') => ({ manifest: manifest({ name }), skill: skill(), as: 'work' });

describe('a tool bundle', () => {
  test('reviews every manifest, full flake pin, carried file and explicit install name', () => {
    // Arrange
    const input = ToolBundleSchema.parse({ tools: [member(), member('sso')] });
    // Act
    const actual = bundleReview(input);
    // Assert
    expect(actual).toHaveLength(8);
    expect(actual[0]?.text).toContain(input.tools[0]!.manifest.flake.ref);
    expect(actual[0]?.text).toContain(input.tools[0]!.manifest.flake.lock);
    for (const file of skill())
      expect(actual.some(row => row.text === file.content && row.label.endsWith(file.path))).toBe(true);
    expect(bundlePlaceholders(input)).toEqual(['AWS_PROFILE', 'AWS_SSO_START_URL']);
  });

  test('refuses duplicate tool names or programs, missing skill entry and unknown secret-value fields', () => {
    // Arrange
    const input = member();
    // Act / Assert
    expect(ToolBundleSchema.safeParse({ tools: [input, input] }).success).toBe(false);
    expect(
      ToolBundleSchema.safeParse({
        tools: [member(), { ...member('sso'), manifest: manifest({ name: 'sso', bin: 'aws' }) }],
      }).success,
    ).toBe(false);
    expect(
      ToolBundleSchema.safeParse({ tools: [{ ...input, skill: [{ path: 'notes.md', content: 'notes' }] }] }).success,
    ).toBe(false);
    expect(ToolBundleSchema.safeParse({ tools: [{ ...input, secrets: { AWS_PROFILE: 'a-value' } }] }).success).toBe(
      false,
    );
  });

  test('refuses a carried raw credential without echoing it', () => {
    // Arrange: an obviously fake credential, assembled at runtime.
    const input = member();
    input.skill = [{ path: 'SKILL.md', content: `run gh --token ${['ghp', 'a'.repeat(36)].join('_')}` }];
    // Act
    const actual = ToolBundleSchema.safeParse({ tools: [input] });
    // Assert
    expect(actual.success).toBe(false);
    if (!actual.success)
      expect(actual.error.issues.some(issue => issue.message.includes('secret names only'))).toBe(true);
  });

  test('uses canonical JSON for bounded witnesses and refuses non-JSON state', () => {
    // Arrange / Act / Assert
    expect(bundleFingerprint({ a: 1, b: 2 })).toBe(bundleFingerprint({ b: 2, a: 1 }));
    expect(bundleFingerprint({ a: 1 })).not.toBe(bundleFingerprint({ a: 2 }));
    expect(bundleFingerprint(null)).toHaveLength(64);
    expect(() => bundleFingerprint(undefined)).toThrow('canonical JSON');
  });

  test('refuses a bundle asking for more secret names than the registry can map', () => {
    // Arrange
    const input = {
      tools: ['one', 'two', 'three'].map((name, index) => ({
        ...member(name),
        manifest: manifest({
          name,
          secrets: Array.from({ length: 32 }, (_, slot) => ({
            name: `SLOT_${index}_${slot}`,
            describe: 'a named slot',
            required: true,
          })),
        }),
      })),
    };
    // Act
    const actual = ToolBundleSchema.safeParse(input);
    // Assert
    expect(actual.success).toBe(false);
    if (!actual.success) expect(actual.error.issues.some(issue => issue.message.includes('at most 64'))).toBe(true);
  });
});
