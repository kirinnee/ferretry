import { describe, expect, test } from 'bun:test';
import { partSpaces, projectPlaceOf, projectSpaces } from '../../daemon/lib/project-place.ts';

describe('the namespaces of a project place and of its parts', () => {
  test('the repository comes before the project folder, and each part follows the same order', () => {
    expect(projectSpaces({ project: 'garden', repo: 'api' }).map(space => space.id)).toEqual(['garden|api', 'garden']);
    expect(partSpaces({ project: 'garden', repo: 'api' }, ['orders', 'stock']).map(space => space.id)).toEqual([
      'garden|api\u0001orders',
      'garden\u0001orders',
      'garden|api\u0001stock',
      'garden\u0001stock',
    ]);
    expect(partSpaces({ project: 'garden' }, ['orders']).map(space => space.id)).toEqual(['garden\u0001orders']);
  });

  test('no place or no key is no part', () => {
    expect(partSpaces(undefined, ['orders'])).toEqual([]);
    expect(partSpaces({ project: 'garden' }, [])).toEqual([]);
  });

  test('an id is read back to its project, repository and part', () => {
    expect(projectPlaceOf('garden')).toEqual({ project: 'garden' });
    expect(projectPlaceOf('garden|api')).toEqual({ project: 'garden', repo: 'api' });
    expect(projectPlaceOf('garden|api\u0001order intake')).toEqual({
      project: 'garden',
      repo: 'api',
      part: 'order intake',
    });
    expect(projectPlaceOf('garden\u0001orders')).toEqual({ project: 'garden', part: 'orders' });
  });
});
