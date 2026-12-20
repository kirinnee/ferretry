import { describe, expect, test } from 'bun:test';
import { type WorkJoinReport, WorkJoinReportSchema } from '../../../contract/work-join.ts';

describe('the work join contract', () => {
  const report: WorkJoinReport = {
    at: '2026-12-20T10:00:00.000Z',
    intent: 'F3',
    refused: [],
    units: [],
    invalidations: [{ unit: 'unit-F1', task: 'F1', by: 'F3', reason: 'new goal', source: 'spec', running: true }],
    waits: [{ task: 'F3', on: 'F1', reason: 'file' }],
    clashes: [{ task: 'F3', on: 'F1', ours: 'src', theirs: 'src/a.ts' }],
    trains: [{ pr: 'example/work#1', url: 'https://github.com/example/work/pull/1', before: 'train-1', after: null }],
    approval: 'owner',
  };
  test('accepts the preview without granting an apply', () => {
    // Arrange + Act
    // Assert
    expect(WorkJoinReportSchema.parse(report)).toEqual(report);
    expect(WorkJoinReportSchema.safeParse({ ...report, apply: true }).success).toBe(false);
    expect(
      WorkJoinReportSchema.safeParse({ ...report, trains: [{ unit: 'unit-F1', before: 'train-1', after: null }] })
        .success,
    ).toBe(false);
    expect(
      WorkJoinReportSchema.safeParse({ ...report, trains: [{ group: 'unit-F1', before: 'train-1', after: null }] })
        .success,
    ).toBe(false);
  });
  test('refuses unknown sources, empty reasons, bad task ids and bad instants', () => {
    // Arrange + Act
    // Assert
    expect(WorkJoinReportSchema.safeParse({ ...report, intent: 'unknown' }).success).toBe(false);
    expect(WorkJoinReportSchema.safeParse({ ...report, at: 'yesterday' }).success).toBe(false);
    expect(
      WorkJoinReportSchema.safeParse({ ...report, invalidations: [{ ...report.invalidations[0], source: 'guess' }] })
        .success,
    ).toBe(false);
    expect(
      WorkJoinReportSchema.safeParse({ ...report, invalidations: [{ ...report.invalidations[0], reason: ' ' }] })
        .success,
    ).toBe(false);
  });
});
