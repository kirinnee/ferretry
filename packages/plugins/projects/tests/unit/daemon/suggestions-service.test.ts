import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { ProjectInfo, SuggestionsAnswer, SuggestionsFile } from '../../../contract/index.ts';
import {
  dismissSuggestionRoute,
  scanSuggestionsRoute,
  suggestionsRoute,
} from '../../../daemon/features/suggestions/routes.ts';
import type { SuggestScanResult } from '../../../daemon/features/suggestions/scan.ts';
import { ProjectSuggestions } from '../../../daemon/features/suggestions/service.ts';

const HOME = '/home/me';
const project = (path: string): ProjectInfo =>
  ({
    id: '00000000-0000-4000-8000-000000000001',
    name: path,
    path,
    source: 'existing-folder',
    createdAt: '2026-12-14T00:00:00.000Z',
  }) as ProjectInfo;

const found = (...paths: string[]): SuggestScanResult => ({
  suggestions: paths.map(path => ({
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    kind: 'folder' as const,
    repoCount: 2,
    repoNames: ['a', 'b'],
  })),
});

function over(options: { projects?: ProjectInfo[]; result?: SuggestScanResult; folders?: string[] } = {}) {
  let file: SuggestionsFile = { format: 1, dismissed: [], seen: [] };
  const state = { projects: options.projects ?? [], result: options.result ?? found(), kicks: 0 };
  const folders = new Set(options.folders ?? []);
  const service = new ProjectSuggestions({
    store: {
      read: async () => file,
      update: async change => {
        file = change(file);
      },
    },
    projects: async () => state.projects,
    scan: async () => state.result,
    isDirectory: async path => folders.has(path),
    home: async () => HOME,
    now: () => '2026-12-14T09:00:00.000Z' as Instant,
    requestRun: () => {
      state.kicks++;
    },
  });
  return { service, state, folders, file: () => file };
}

const paths = (answer: SuggestionsAnswer) => answer.suggestions.map(suggestion => suggestion.path);

describe('ProjectSuggestions', () => {
  test('before any scan nothing is suggested and no scan is claimed to have run', async () => {
    const { service } = over();
    expect(await service.answer()).toEqual({ suggestions: [], dismissed: [], scanning: false });
  });

  test('after a scan the result is held and carries when it ended; a stopped scan says why', async () => {
    const { service, state } = over({ result: { ...found(`${HOME}/ws/nitroso`), stoppedBy: 'time' } });
    await service.runScan();
    const answer = await service.answer();
    expect(paths(answer)).toEqual([`${HOME}/ws/nitroso`]);
    expect(answer).toMatchObject({ scannedAt: '2026-12-14T09:00:00.000Z', stoppedBy: 'time', scanning: false });
    expect(state.kicks).toBe(0);
  });

  test('a suggestion that becomes a project, or holds one, drops out without a new scan', async () => {
    const { service, state } = over({ result: found(`${HOME}/ws/a`, `${HOME}/ws/b`, `${HOME}/ws/c`) });
    await service.runScan();
    state.projects = [project(`${HOME}/ws/a`), project(`${HOME}/ws/b/inner`)];
    expect(paths(await service.answer())).toEqual([`${HOME}/ws/c`]);
  });

  test('"Not now" is remembered and answers the dismissed list; a repeat changes nothing', async () => {
    const { service, file } = over({ result: found(`${HOME}/ws/a`, `${HOME}/ws/b`) });
    await service.runScan();
    await service.dismiss(`${HOME}/ws/a`);
    const answer = await service.dismiss(`${HOME}/ws/a`);
    expect(paths(answer)).toEqual([`${HOME}/ws/b`]);
    expect(answer.dismissed).toEqual([`${HOME}/ws/a`]);
    expect(file().dismissed).toEqual([`${HOME}/ws/a`]);
  });

  test('a folder a ferret ran in marks the suggestion that holds it, and is offered itself when no scan reached it', async () => {
    const { service } = over({ result: found(`${HOME}/ws/nitroso`) });
    await service.runScan();
    await service.markSeen(`${HOME}/ws/nitroso/zinc`);
    await service.markSeen(`${HOME}/deep/er/than/the/scan/repo`);
    const answer = await service.answer();
    expect(answer.suggestions.map(s => [s.path, s.ferretsRan])).toEqual([
      [`${HOME}/deep/er/than/the/scan/repo`, true],
      [`${HOME}/ws/nitroso`, true],
    ]);
    expect(answer.suggestions[0]).toMatchObject({ kind: 'repo', repoCount: 1 });
  });

  test('a ferret folder that is a project now is not offered, and one put off stays off', async () => {
    const { service, state } = over();
    await service.markSeen(`${HOME}/a`);
    await service.markSeen(`${HOME}/b`);
    state.projects = [project(`${HOME}/a`)];
    await service.dismiss(`${HOME}/b`);
    expect(paths(await service.answer())).toEqual([]);
  });

  test('a scan forgets a ferret folder that is no longer a folder, and keeps the others', async () => {
    const { service, file } = over({ folders: [`${HOME}/kept`] });
    await service.markSeen(`${HOME}/kept`);
    await service.markSeen(`${HOME}/gone`);
    await service.runScan();
    expect(file().seen).toEqual([`${HOME}/kept`]);
  });

  test('the ferret folders and the dismissed folders are bounded: the oldest is forgotten first', async () => {
    const { service, file } = over();
    for (let n = 0; n < 130; n++) await service.markSeen(`${HOME}/seen-${n}`);
    expect(file().seen).toHaveLength(100);
    expect(file().seen[0]).toBe(`${HOME}/seen-30`);
    for (let n = 0; n < 520; n++) await service.dismiss(`${HOME}/off-${n}`);
    expect(file().dismissed).toHaveLength(500);
    expect(file().dismissed[0]).toBe(`${HOME}/off-20`);
  });

  test('a project at the home folder hides nothing', async () => {
    const { service } = over({ projects: [project(HOME)], result: found(`${HOME}/ws/a`) });
    await service.runScan();
    expect(paths(await service.answer())).toEqual([`${HOME}/ws/a`]);
  });
});

const call = (body?: unknown): CallContext =>
  ({
    request: { text: async () => JSON.stringify(body) },
    params: new Map(),
  }) as unknown as CallContext;
const json = (response: { readonly status: number; readonly body: unknown }) => ({
  status: response.status,
  body: JSON.parse(String(response.body)) as SuggestionsAnswer,
});

describe('the suggestion routes', () => {
  test('GET answers what is held', async () => {
    const { service } = over({ result: found(`${HOME}/ws/a`) });
    await service.runScan();
    const answered = json(await suggestionsRoute(service)(call()));
    expect(answered.status).toBe(200);
    expect(paths(answered.body)).toEqual([`${HOME}/ws/a`]);
  });

  test('POST scan asks the kernel for a scan and answers 202 saying one is running', async () => {
    const { service, state } = over({ result: found(`${HOME}/ws/a`) });
    const answered = json(await scanSuggestionsRoute(service)(call()));
    expect(answered.status).toBe(202);
    expect(answered.body.scanning).toBe(true);
    expect(state.kicks).toBe(1);
  });

  test('POST dismiss remembers the folder; a relative path or extra field is a 400 and remembers nothing', async () => {
    const { service, file } = over({ result: found(`${HOME}/ws/a`) });
    await service.runScan();
    const answered = json(await dismissSuggestionRoute(service)(call({ path: `${HOME}/ws/a` })));
    expect(answered.status).toBe(200);
    expect(paths(answered.body)).toEqual([]);
    for (const bad of [{ path: 'ws/a' }, { path: `${HOME}/x`, more: 1 }, {}]) {
      const failed = await dismissSuggestionRoute(service)(call(bad)).then(
        () => undefined,
        (error: { status?: number }) => error.status,
      );
      expect(failed).toBe(400);
    }
    expect(file().dismissed).toEqual([`${HOME}/ws/a`]);
  });
});
