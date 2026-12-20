import { describe, expect, test } from 'bun:test';
import { McpScanViewSchema, type McpListRow } from '../../../contract/index.ts';
import { boundScan } from '../../../daemon/lib/mcp-sources.ts';

const row = (): McpListRow => ({
  id: 'a'.repeat(64),
  name: 'notes',
  otherNames: [],
  kind: 'command',
  target: 'npx',
  foundIn: [{ harness: 'codex', file: 'config.toml', scope: 'harness', keyInFile: false }],
  keyNames: [],
  suggestedLayer: 'global',
});

describe('MCP scan display bounds', () => {
  test('bounds every displayed string and collection and keeps the full opaque id', () => {
    // Arrange
    const input = {
      rows: [
        {
          ...row(),
          name: 'n'.repeat(257),
          otherNames: Array.from({ length: 33 }, () => 'a'.repeat(257)),
          target: 't'.repeat(2049),
          keyNames: Array.from({ length: 65 }, () => 'k'.repeat(257)),
          foundIn: Array.from({ length: 65 }, () => ({
            ...row().foundIn[0]!,
            harness: 'h'.repeat(65),
            file: 'f'.repeat(513),
            repo: 'r'.repeat(257),
          })),
        },
      ],
      problems: Array.from({ length: 101 }, () => 'p'.repeat(513)),
    };

    // Act
    const actual = boundScan(input);

    // Assert
    expect(McpScanViewSchema.safeParse(actual).success).toBe(true);
    expect(actual.rows[0]?.id).toBe(input.rows[0]?.id);
    expect(actual.rows[0]?.name).toHaveLength(256);
    expect(actual.rows[0]?.otherNames).toHaveLength(32);
    expect(actual.rows[0]?.otherNames[0]).toHaveLength(256);
    expect(actual.rows[0]?.target).toHaveLength(2048);
    expect(actual.rows[0]?.keyNames).toHaveLength(64);
    expect(actual.rows[0]?.keyNames[0]).toHaveLength(256);
    expect(actual.rows[0]?.foundIn).toHaveLength(64);
    expect(actual.rows[0]?.foundIn[0]?.harness).toHaveLength(64);
    expect(actual.rows[0]?.foundIn[0]?.file).toHaveLength(512);
    expect(actual.rows[0]?.foundIn[0]?.repo).toHaveLength(256);
    expect(actual.problems).toHaveLength(100);
    expect(actual.problems.at(-1)).toContain('omitted or shortened');
  });

  test('empty display fields get readable placeholders and an explicit notice', () => {
    // Arrange
    const input = {
      rows: [
        {
          ...row(),
          name: '',
          otherNames: [''],
          target: '',
          keyNames: [''],
          foundIn: [{ ...row().foundIn[0]!, harness: '', file: '', repo: '' }],
        },
      ],
      problems: [''],
    };

    // Act
    const actual = boundScan(input);

    // Assert
    expect(McpScanViewSchema.safeParse(actual).success).toBe(true);
    expect(actual.rows[0]?.name).toBe('Unnamed server');
    expect(actual.rows[0]?.target).toBe('Unspecified target');
    expect(actual.rows[0]?.foundIn[0]?.harness).toBe('unknown');
    expect(actual.problems.at(-1)).toContain('omitted or shortened');
  });

  test('omits invalid identities and unusable locations without changing a valid identity', () => {
    // Arrange
    const input = {
      rows: [
        row(),
        { ...row(), id: 'invalid:id' },
        { ...row(), id: 'b'.repeat(129) },
        { ...row(), foundIn: [{ ...row().foundIn[0]!, harness: 'invalid/harness' }] },
        { ...row(), foundIn: [] },
      ],
      problems: [],
    };

    // Act
    const actual = boundScan(input);

    // Assert
    expect(McpScanViewSchema.safeParse(actual).success).toBe(true);
    expect(actual.rows).toEqual([row()]);
    expect(actual.problems.at(-1)).toContain('omitted or shortened');
  });

  test('an already bounded scan retains its fields without a notice', () => {
    // Arrange
    const input = { rows: [row()], problems: ['One source could not be read.'] };

    // Act / Assert
    expect(boundScan(input)).toEqual(input);
  });
});
