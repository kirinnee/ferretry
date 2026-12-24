/**
 * The words of the push a watched pull request sends, with the WORST input: the longest repository, owner and PR title. A push has a
 * title (at most 40 characters) and a body (at most 120); both go through the checker as the title and the first line of `why`,
 * the way the Agenda's buzz test does. `watch/service.ts` hands each event to `buzzOf` / `summaryBuzzOf` (words.ts) and
 * `daemon/index.ts` only passes the push on to Access, so both are covered here.
 */
import { describe, expect, test } from 'bun:test';
import { AGENDA_PUSH_BODY_LENGTH, AGENDA_PUSH_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { noticeWordFaults } from '@ferretry/core-asks/contract/v2/testing';
import type { WatchedPull } from '../../contract/index.ts';
import type * as Index from '../../daemon/index.ts';
import { eventsOf } from '../../daemon/features/watch/events.ts';
import type * as Service from '../../daemon/features/watch/service.ts';
import { buzzOf, summaryBuzzOf } from '../../daemon/features/watch/words.ts';

export type Covered = [typeof Index, typeof Service];

const repo = {
  provider: 'github',
  owner: 'o'.repeat(39),
  name: 'a-repository-with-a-very-long-name '.repeat(3).trim(),
} as const;
const pull = (over: Partial<WatchedPull> = {}): WatchedPull => ({
  repo,
  number: 123_456,
  title: 'A pull request title that goes on and on about many different things '.repeat(6).trim(),
  author: { login: 'me' },
  state: 'open',
  draft: false,
  review: 'none',
  ci: 'running',
  headSha: 'abcdef1',
  headRef: 'fix',
  baseRef: 'main',
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  url: 'https://github.com/o/r/pull/1',
  mine: true,
  requestedMe: false,
  comments: 0,
  ...over,
});

const faults = (push: { readonly title: string; readonly body: string }): string[] => [
  ...(push.title.length > AGENDA_PUSH_TITLE_LENGTH ? [`the title is ${push.title.length} characters`] : []),
  ...(push.body.length > AGENDA_PUSH_BODY_LENGTH ? [`the body is ${push.body.length} characters`] : []),
  ...noticeWordFaults({ title: push.title, why: push.body }),
];

describe('the push of a watched pull request', () => {
  test('says a title and a body within the rules for every event, with the longest names', () => {
    const lines = [
      ...eventsOf(
        [pull()],
        [pull({ ci: 'failing', review: 'approved', comments: 3 })],
        [{ pull: pull(), merged: true }],
      ),
      ...eventsOf([], [pull({ mine: false, requestedMe: true })], []),
    ];
    expect(lines.length).toBeGreaterThan(3);
    for (const line of lines) expect(faults(buzzOf('p', line))).toEqual([]);
  });

  test('says the summary of many requests within the rules', () => {
    const lines = Array.from(
      { length: 31 },
      (_, index) => eventsOf([], [pull({ mine: false, requestedMe: true, number: index + 1 })], [])[0],
    ).filter(line => line !== undefined);
    expect(faults(summaryBuzzOf('p', lines))).toEqual([]);
  });
});
