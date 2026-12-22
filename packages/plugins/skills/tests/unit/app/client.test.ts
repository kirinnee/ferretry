import { describe, expect, it } from 'bun:test';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { SkillsEndpoints } from '../../../contract/index.ts';
import { scripted } from './skills-support.ts';

describe('Skills’ listed-file wire', () => {
  it('G175 reads a SKILL.md only by a listed path, with the ferret as a query when there is one', async () => {
    const { client, calls } = scripted({
      'GET /v1/skills/file': (init: unknown) => ({
        path: (init as { query: { path: string } }).query.path,
        content: '# x',
      }),
    });
    const api = endpointsClient(SkillsEndpoints, client);
    expect((await api.file({ query: { path: '/a/SKILL.md' } })).content).toBe('# x');
    await api.file({ query: { path: '/a/SKILL.md', ferretId: 'f1' } });
    expect(calls.map(call => call.init)).toEqual([
      { query: { path: '/a/SKILL.md' } },
      { query: { path: '/a/SKILL.md', ferretId: 'f1' } },
    ]);
  });
});
