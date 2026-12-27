import { describe, expect, test } from 'bun:test';
import { filesystemConfigure, filesystemUse } from '../../contract/index.ts';
import manifest from '../../manifest.ts';

/**
 * The project page's own routes, by what they do: a read that shows no secret and changes nothing is `filesystem.use`
 * (no passkey for a paired device); a write is `filesystem.configure` (the passkey step-up). The inventory with each
 * route's data is in the PR that classified them; this keeps the split from drifting.
 */
const demandOf = (key: string) => manifest.actions.routes.find(route => route.key === key)?.capability;

describe('project routes: reads ask no passkey, writes keep it', () => {
  test.each([
    'GET /v1/projects/folders',
    'GET /v1/projects/:id/repos',
    'GET /v1/projects/:id/removal',
    'GET /v1/projects/:id/files',
    'GET /v1/projects/:id/files/content',
    'GET /v1/projects/:id/files/status',
    'POST /v1/projects/:id/files/rescan',
  ])('%s is filesystem.use', key => {
    expect(demandOf(key)).toEqual(filesystemUse);
  });

  test.each([
    'POST /v1/projects',
    'DELETE /v1/projects/:id',
    'POST /v1/projects/folders',
    'PUT /v1/projects/:id/accounts',
    'PUT /v1/projects/:id/repo-order',
    'POST /v1/projects/:id/repos',
  ])('%s keeps filesystem.configure', key => {
    expect(demandOf(key)).toEqual(filesystemConfigure);
  });

  test('the project list is an ungoverned read of names and paths', () => {
    expect(demandOf('GET /v1/projects')).toBeUndefined();
  });
});
