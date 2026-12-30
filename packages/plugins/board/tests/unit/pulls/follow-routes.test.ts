import { describe, expect, it } from 'bun:test';
import { followRoutes } from '../../../daemon/routes/follows.ts';

const PR = 'https://github.com/pebble/garden/pull/7';
const FOLLOW = {
  ferret: 'brisa',
  url: PR,
  on: ['merged' as const],
  at: '2026-10-30T12:00:00.000Z',
  heard: { red: 'x' },
};

const rig = () => {
  const asked: unknown[][] = [];
  const did =
    (name: string) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return [FOLLOW];
    };
  return {
    asked,
    routes: followRoutes({ follow: did('follow'), unfollow: did('unfollow'), following: did('following') }),
  };
};
const call = (ferret: string | undefined, body?: unknown) =>
  ({
    actor: ferret === undefined ? 'admin-cli' : 'ferret',
    ...(ferret === undefined ? {} : { credential: { tokenClass: 'ferret', ferret } }),
    request: new Request('http://daemon/', {
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      headers: { 'content-type': 'application/json' },
    }),
  }) as never;

describe('the routes of following', () => {
  it('should be the calling ferret’s own, and answer what it follows and no more of what is kept', async () => {
    const { asked, routes } = rig();
    const answers = [
      await routes['GET /v1/board/follows'](call('brisa')),
      await routes['POST /v1/board/follows'](call('brisa', { url: PR, on: ['merged'] })),
      await routes['POST /v1/board/follows/end'](call('brisa', { url: PR })),
    ];
    expect(asked).toEqual([
      ['following', 'brisa'],
      ['follow', 'brisa', { url: PR, on: ['merged'] }],
      ['unfollow', 'brisa', PR],
    ]);
    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain('heard');
  });

  it('should refuse a person, for whom nothing is told', async () => {
    const { asked, routes } = rig();
    expect((async () => await routes['GET /v1/board/follows'](call(undefined)))()).rejects.toThrow(
      'only a ferret follows',
    );
    expect(asked).toEqual([]);
  });
});
