import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

describe('projects manifest', () => {
  test('declares the registry routes with their security descriptors', () => {
    const routes = manifest.actions.routes;
    expect(routes.map(route => route.key)).toEqual([
      'GET /v1/projects',
      'POST /v1/projects',
      'GET /v1/projects/suggestions',
      'POST /v1/projects/suggestions/scan',
      'POST /v1/projects/suggestions/dismiss',
      'GET /v1/projects/jobs/:id',
      'PATCH /v1/projects/:id',
      'POST /v1/projects/:id/move',
      'POST /v1/projects/:id/archive',
      'POST /v1/projects/:id/unarchive',
      'GET /v1/projects/:id/folder',
      'DELETE /v1/projects/:id',
      'GET /v1/projects/:id/removal',
      'GET /v1/projects/folders',
      'POST /v1/projects/folders',
      'PUT /v1/projects/:id/accounts',
      'PUT /v1/projects/:id/repo-order',
      'GET /v1/projects/:id/repos',
      'POST /v1/projects/:id/repos/extra',
      'DELETE /v1/projects/:id/repos/extra',
      'POST /v1/projects/:id/repos/scan',
      'POST /v1/projects/:id/repos',
      'GET /v1/projects/:id/settings-proposal',
      'PUT /v1/projects/:id/settings-proposal',
      'DELETE /v1/projects/:id/settings-proposal',
      'GET /v1/projects/:id/files',
      'GET /v1/projects/:id/files/content',
      'GET /v1/projects/:id/files/status',
      'POST /v1/projects/:id/files/rescan',
    ]);
    for (const route of routes) expect(route.minimum).toBe('operator');
    const caller = (key: string) => routes.find(route => route.key === key)?.caller;
    expect(caller('PATCH /v1/projects/:id')).toBe('person');
    expect(caller('DELETE /v1/projects/:id')).toBe('person');
    expect(caller('POST /v1/projects/:id/move')).toBe('person');
    expect(caller('GET /v1/projects/:id/folder')).toBe('person');
    // A suggestion is offered to a person, and only a person puts one off or asks for a scan.
    for (const key of [
      'GET /v1/projects/suggestions',
      'POST /v1/projects/suggestions/scan',
      'POST /v1/projects/suggestions/dismiss',
    ])
      expect(caller(key)).toBe('person');
  });
  test('owns exactly three state files, format 2 for the registry, and needs nothing', () => {
    expect(manifest.data.state.map(file => [file.path, file.format])).toEqual([
      ['projects.json', 2],
      ['suggestions.json', 1],
      ['settings-proposals.json', 1],
    ]);
    expect('needs' in manifest).toBe(false);
  });
  test('every verb is a `project` verb and every halve is skeleton', async () => {
    expect(manifest.actions.cli.every(verb => verb.verb.startsWith('project '))).toBe(true);
    for (const half of ['daemon', 'app', 'cli']) expect(await import(`../../${half}/index.ts`)).toBeDefined();
  });
});

describe('projects first-run steps', () => {
  test('Connect GitHub comes BEFORE the first ferret: two device pages in one "Projects" segment', () => {
    expect(manifest.onboarding.map(step => [step.id, step.order, step.side, step.group, step.stepHost])).toEqual([
      ['first-ferret', 90, 'client', 'Projects', true],
      ['github', 89, 'client', 'Projects', true],
    ]);
    const slots = manifest.ui.panels.filter(panel => panel.slot === 'onboarding.step').map(panel => panel.id);
    expect(slots).toEqual(['onboarding-step', 'github-step']);
    expect(manifest.ui.panels.find(panel => panel.id === 'github-step')?.order).toBe(89);
    // The flow draws a step only when it is ASKED (`asked: false` leaves it to the closing page's default): the page must be drawn.
    const entries = [...manifest.onboarding].sort((a, b) => a.order - b.order);
    expect(entries.map(entry => entry.id)).toEqual(['github', 'first-ferret']);
    expect(entries.some(entry => 'asked' in entry)).toBe(false);
  });
});

describe('projects launch roots', () => {
  test('takes launch.roots under its one key and launch.parts for the folder words', () => {
    expect(manifest.hooks.takes.map(take => [take.hook.name, 'key' in take ? take.key : undefined])).toEqual([
      ['launch.roots', 'projects'],
      ['launch.parts', undefined],
      ['ferret.started', undefined],
      ['start.decide', undefined],
      ['reference.catalog', '+'],
      ['config.ask-title', 'projects'],
    ]);
  });
});

describe('projects move route (P2)', () => {
  const move = manifest.actions.routes.find(route => route.key === 'POST /v1/projects/:id/move');
  test('is a person’s configure act, recorded in the audit log, and a repeat leaves the same record', () => {
    expect(move).toMatchObject({
      caller: 'person',
      capability: { capability: 'filesystem', axis: 'configure' },
      audit: { record: 'project.moved' },
    });
    expect(move?.naturallyIdempotent).toBeString();
  });
});

describe('projects archive routes (P3)', () => {
  for (const [key, record] of [
    ['POST /v1/projects/:id/archive', 'project.archived'],
    ['POST /v1/projects/:id/unarchive', 'project.unarchived'],
  ] as const)
    test(`${key} is a person’s configure act, audited by id, and a repeat leaves the same record`, () => {
      const route = manifest.actions.routes.find(entry => entry.key === key);
      expect(route).toMatchObject({
        caller: 'person',
        capability: { capability: 'filesystem', axis: 'configure' },
        audit: { record },
      });
      expect(route?.naturallyIdempotent).toBeString();
    });
});

describe('the settings-proposal routes (P8, "Copy settings to…")', () => {
  for (const [key, audit] of [
    ['GET /v1/projects/:id/settings-proposal', { skip: expect.any(String) }],
    ['PUT /v1/projects/:id/settings-proposal', { record: 'project.settings-proposed' }],
    ['DELETE /v1/projects/:id/settings-proposal', { record: 'project.settings-proposal-cleared' }],
  ] as const)
    test(`${key} is a person’s configure act, behind the unlock`, () => {
      expect(manifest.actions.routes.find(entry => entry.key === key)).toMatchObject({
        minimum: 'operator',
        caller: 'person',
        capability: { capability: 'filesystem', axis: 'configure' },
        audit,
      });
    });
});

describe('projects rename route (B5-19 S11)', () => {
  const rename = manifest.actions.routes.find(route => route.key === 'PATCH /v1/projects/:id');
  test('is a person’s act that needs filesystem.configure and is audited, never skipped', () => {
    expect(rename).toMatchObject({
      minimum: 'operator',
      caller: 'person',
      capability: { capability: 'filesystem', axis: 'configure' },
      audit: { record: 'project.renamed' },
    });
  });
  test('the Settings screen is its own screen beside the project page', () => {
    expect(manifest.ui.screens.map(entry => [entry.id, entry.path])).toEqual([
      ['projects', 'projects'],
      ['project', 'projects/:id'],
      ['project-settings', 'projects/:id/settings'],
    ]);
  });
});
