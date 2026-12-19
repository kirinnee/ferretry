import { describe, expect, test } from 'bun:test';
import { metaOf, resumeMeta } from '../../daemon/lib/meta.ts';

const APP = {
  server: 'charts',
  tool: 'plot',
  resourceUri: 'ui://charts/plot.html',
  sha256: 'a'.repeat(64),
  bytes: 1200,
};
const wrap = (members: unknown) => ({ _meta: { 'ferretry.dev': members } });

describe('what an update says in _meta["ferretry.dev"]', () => {
  test('an update with no _meta says nothing, so an agent that numbers nothing reads as it always did', () => {
    expect(metaOf(undefined, { sessionUpdate: 'agent_message_chunk' })).toEqual({});
    expect(metaOf({}, {})).toEqual({});
    expect(metaOf({ _meta: { other: { seq: 4 } } }, { _meta: { 'someone.else': { seq: 9 } } })).toEqual({});
  });

  test('seq, app and compaction are read from the update, or from the notification when the update has none', () => {
    expect(
      metaOf({}, wrap({ seq: 7, app: APP, compaction: { trigger: 'auto', tokensBefore: 90, tokensAfter: 10 } })),
    ).toEqual({
      seq: 7,
      app: APP,
      compaction: { trigger: 'auto', tokensBefore: 90, tokensAfter: 10 },
    });
    expect(metaOf(wrap({ seq: 3 }), {})).toEqual({ seq: 3 });
    expect(metaOf(wrap({ seq: 3 }), wrap({ seq: 8 }))).toEqual({ seq: 8 });
  });

  test('a member that does not parse is dropped on its own, never guessed, and the others stay', () => {
    for (const seq of [0, -1, 1.5, '2', null, Number.NaN, 2 ** 41]) expect(metaOf({}, wrap({ seq }))).toEqual({});
    expect(metaOf({}, wrap({ seq: 2, app: { ...APP, resourceUri: 'https://x.test/a' } }))).toEqual({ seq: 2 });
    expect(metaOf({}, wrap({ seq: 2, app: { ...APP, sha256: 'xyz' } }))).toEqual({ seq: 2 });
    expect(metaOf({}, wrap({ seq: 2, compaction: { trigger: 'whenever' } }))).toEqual({ seq: 2 });
    expect(metaOf({}, wrap('not an object'))).toEqual({});
  });

  test('a resume names the highest recorded seq under the namespace', () => {
    expect(resumeMeta(12)).toEqual({ _meta: { 'ferretry.dev': { lastSeq: 12 } } });
  });
});
