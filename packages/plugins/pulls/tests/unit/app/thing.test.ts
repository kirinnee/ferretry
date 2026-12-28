import { describe, expect, it } from 'bun:test';
import {
  openedByLink,
  placeOf,
  pullTabOf,
  runPlaceOf,
  type Thing,
  thingId,
  thingLabel,
  thingName,
  thingOfPath,
  thingPath,
} from '../../../app/lib/thing.ts';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const repo = { project: PROJECT, owner: 'octo', name: 'demo' };
const pull = { kind: 'pull', ...repo, number: 9 } as const;
const run = { kind: 'run', ...repo, runId: 52037049715 } as const;
const issue = { kind: 'issue', ...repo, number: 9 } as const;

describe('one thing of a project', () => {
  it.each<[string, Thing]>([
    ['a pull request', pull],
    ['its files', { ...pull, tab: 'files' }],
    ['its CI', { ...pull, tab: 'ci' }],
    ['a comment of it', { ...pull, at: { comment: 'issuecomment-4' } }],
    ['a comment on a line', { ...pull, tab: 'files', at: { comment: 'discussion_r4' } }],
    ['lines of a file', { ...pull, tab: 'files', at: { path: 'src/a b?.ts', line: 3, endLine: 8, side: 'left' } }],
    ['a run', run],
    ['a job of an attempt', { ...run, attempt: 2, jobId: 77 }],
    ['an issue', issue],
    ['a comment of an issue', { ...issue, at: { comment: 'issuecomment-4' } }],
  ])('%s is read back from its own address', (_what, thing) => {
    expect(thingOfPath(thingPath('studio one', thing))).toEqual(thing);
    expect(thingOfPath(thingPath('studio one', thing, true))).toEqual(thing);
  });

  it('knows when a link led to a page', () => {
    const search = (to: string) => new URL(to, 'http://x').search;
    expect(openedByLink(search(thingPath('studio', pull, true)))).toBe(true);
    expect(openedByLink(search(thingPath('studio', pull)))).toBe(false);
  });

  it('is no other address of the app, and none that names nothing real', () => {
    const at = `/d/studio/pulls/${PROJECT}`;
    for (const to of [
      '/d/studio/projects',
      `${at}/octo~demo/0`,
      `${at}/octo~demo/runs/9/ci`,
      `${at}/octo/9`,
      `${at}/octo~../9`,
      `${at}/%E0%A4%A/9`,
      '/d/studio/pulls/not-a-project/octo~demo/9',
    ])
      expect(thingOfPath(to)).toBeUndefined();
  });

  it('reads a place strictly: anything else in the address is no place', () => {
    expect(placeOf('')).toBeUndefined();
    expect(placeOf('?comment=x')).toBeUndefined();
    expect(placeOf('?file=')).toBeUndefined();
    expect(placeOf('?file=a.ts')).toEqual({ path: 'a.ts' });
    expect(placeOf('?file=a.ts&line=x&end=4&side=up')).toEqual({ path: 'a.ts' });
    expect(runPlaceOf('?attempt=0&job=-1')).toEqual({});
    expect(pullTabOf('?tab=other')).toBeUndefined();
  });

  it('has one id however its repository is spelled, and tells the kinds apart', () => {
    expect(thingId({ ...pull, owner: 'Octo' })).toBe(thingId(pull));
    expect(new Set([pull, run, issue].map(thingId)).size).toBe(3);
  });

  it('has a short name for its tab and a whole one', () => {
    expect([pull, run, issue].map(thingLabel)).toEqual(['#9', 'CI run', 'Issue #9']);
    expect([pull, run, { ...run, jobId: 1 }, issue].map(thingName)).toEqual([
      'Pull request octo/demo#9',
      'CI run of octo/demo',
      'CI job of octo/demo',
      'Issue octo/demo#9',
    ]);
  });
});
