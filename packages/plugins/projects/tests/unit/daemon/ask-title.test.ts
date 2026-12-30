/** What a settings ask calls a project's file: the name and handle, never the number; a project nobody knows has no title. */
import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '../../../contract/index.ts';
import { askTitle, projectTitle } from '../../../daemon/features/ask-title.ts';

const GARDEN = '11111111-1111-4111-8111-111111111111';

describe('the title of a project in a settings ask', () => {
  test('is the name with its handle, or the name alone', () => {
    expect(projectTitle({ name: 'Garden', handle: 'garden' })).toBe('Garden (+garden)');
    expect(projectTitle({ name: 'Garden' })).toBe('Garden');
  });

  test('is read by the project id; an id nobody holds, and a word that is no id, have none', async () => {
    const registry = {
      find: async (id: string) =>
        id === GARDEN ? ({ id, name: 'Garden', handle: 'garden' } as unknown as ProjectInfo) : undefined,
    };
    const title = askTitle(registry as never);
    expect(await title.read(GARDEN)).toBe('Garden (+garden)');
    expect(await title.read('22222222-2222-4222-8222-222222222222')).toBeUndefined();
    expect(await title.read('limits')).toBeUndefined();
  });
});
