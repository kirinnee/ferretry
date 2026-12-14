import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  MAX_DISMISSED_SUGGESTIONS,
  MAX_SUGGESTIONS,
  type ProjectInfo,
  type SuggestionsAnswer,
  type SuggestionsFile,
} from '../../../contract/index.ts';
import { UNBOUNDED, type SuggestBound } from '../../../daemon/features/suggestions/bound.ts';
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

function over(
  options: {
    projects?: ProjectInfo[];
    result?: SuggestScanResult;
    folders?: string[];
    /** The paths the privacy policy lets be said (default: every one). */
    visible?: (paths: readonly string[], gate?: () => Promise<void>) => Promise<ReadonlySet<string>>;
    isDirectory?: (path: string) => Promise<boolean>;
    bound?: (signal: AbortSignal, work: 'scan' | 'cleanup') => SuggestBound;
    scan?: (projects: readonly ProjectInfo[], bound: SuggestBound) => Promise<SuggestScanResult>;
  } = {},
) {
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
    scan: options.scan ?? (async () => state.result),
    bound: options.bound ?? (() => UNBOUNDED),
    visible: options.visible ?? (async paths => new Set(paths)),
    isDirectory: options.isDirectory ?? (async path => folders.has(path)),
    home: async () => HOME,
    now: () => '2026-12-14T09:00:00.000Z' as Instant,
    requestRun: () => {
      state.kicks++;
    },
  });
  return {
    service,
    state,
    folders,
    file: () => file,
    put: (change: Partial<SuggestionsFile>) => {
      file = { ...file, ...change };
    },
  };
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

describe('privacy of remembered folders (finding 2)', () => {
  const only =
    (...allowed: string[]) =>
    async (paths: readonly string[]) =>
      new Set(paths.filter(path => allowed.includes(path)));

  test('a ferret folder the policy does not accept is not remembered at all', async () => {
    const { service, file } = over({ visible: only(`${HOME}/ok`) });
    await service.markSeen(`${HOME}/keys-above/repo`);
    await service.markSeen(`${HOME}/ok`);
    expect(file().seen).toEqual([`${HOME}/ok`]);
  });

  test('a remembered folder that is not acceptable now (a sign-in file appeared above it) is not said', async () => {
    const { service, put } = over({ visible: only(`${HOME}/ok`) });
    put({ seen: [`${HOME}/ok`, `${HOME}/private/repo`] });
    expect(paths(await service.answer())).toEqual([`${HOME}/ok`]);
  });

  test('the gate is handed to the judgment, and a path it hides is in no part of the answer', async () => {
    const asked: (undefined | (() => Promise<void>))[] = [];
    const gate = async () => undefined;
    const { service, put } = over({
      visible: async (all, given) => {
        asked.push(given);
        return new Set(all.filter(path => path.startsWith(HOME)));
      },
    });
    put({ seen: ['/srv/outside/repo', `${HOME}/in/repo`], dismissed: ['/srv/outside/off', `${HOME}/in/off`] });
    const answer = await service.answer(gate);
    expect(asked).toEqual([gate]);
    expect(JSON.stringify(answer)).not.toContain('/srv/outside');
    expect(paths(answer)).toEqual([`${HOME}/in/repo`]);
    expect(answer.dismissed).toEqual([`${HOME}/in/off`]);
  });

  test('scan and dismiss answer through the same gate', async () => {
    const asked: unknown[] = [];
    const gate = async () => undefined;
    const { service } = over({
      visible: async (all, given) => {
        asked.push(given);
        return new Set(all);
      },
    });
    await service.requestScan(gate);
    await service.dismiss(`${HOME}/x`, gate);
    expect(asked).toEqual([gate, gate]);
  });

  test('what a hidden dismissal covers is still kept off the list (hiding the path is not un-dismissing it)', async () => {
    const { service, put } = over({ result: found(`${HOME}/ws/a`), visible: only() });
    await service.runScan();
    put({ dismissed: [`${HOME}/ws/a`] });
    const answer = await service.answer();
    expect(answer.dismissed).toEqual([]);
    expect(paths(answer)).toEqual([]);
  });

  test("the routes pass the caller's own outside-home gate (an ApiError from it hides outside folders, never fails the answer)", async () => {
    const seenGate: unknown[] = [];
    const { service } = over({
      visible: async (all, gate) => {
        seenGate.push(gate);
        return new Set(all);
      },
    });
    await suggestionsRoute(service)(call());
    await scanSuggestionsRoute(service)(call());
    await dismissSuggestionRoute(service)(call({ path: `${HOME}/x` }));
    expect(seenGate).toHaveLength(3);
    for (const gate of seenGate) expect(typeof gate).toBe('function');
  });
});

describe('a put-off group takes what is inside it with it (finding 5)', () => {
  test('after "Not now" on a folder, a ferret folder inside it does not come back as its own row', async () => {
    const { service } = over({ result: found(`${HOME}/group`) });
    await service.runScan();
    await service.markSeen(`${HOME}/group/checkout`);
    expect(paths(await service.answer())).toEqual([`${HOME}/group`]);
    const after = await service.dismiss(`${HOME}/group`);
    expect(paths(after)).toEqual([]);
    expect(paths(await service.answer())).toEqual([]);
  });

  test('a ferret folder beside the put-off one is untouched', async () => {
    const { service } = over({ result: found(`${HOME}/group`) });
    await service.runScan();
    await service.markSeen(`${HOME}/group-other`);
    await service.dismiss(`${HOME}/group`);
    expect(paths(await service.answer())).toEqual([`${HOME}/group-other`]);
  });
});

describe('the answer limit comes after "Not now" (finding 6)', () => {
  const many = (count: number): SuggestScanResult => ({
    suggestions: Array.from({ length: count }, (_, n) => ({
      path: `${HOME}/r${String(n).padStart(4, '0')}`,
      name: `r${n}`,
      kind: 'repo' as const,
      repoCount: 1,
      repoNames: [`r${n}`],
    })),
  });

  test('with one more than fits, putting the first off lets the last in, and a full answer says there is more', async () => {
    const { service } = over({ result: many(MAX_SUGGESTIONS + 1) });
    await service.runScan();
    const first = await service.answer();
    expect(first.suggestions).toHaveLength(MAX_SUGGESTIONS);
    expect(first.stoppedBy).toBe('suggestions');
    const after = await service.dismiss(first.suggestions[0]!.path);
    expect(after.suggestions).toHaveLength(MAX_SUGGESTIONS);
    expect(paths(after)).toContain(`${HOME}/r${String(MAX_SUGGESTIONS).padStart(4, '0')}`);
    expect(after.stoppedBy).toBeUndefined();
  });

  test('the dismissal list can be as long as it is allowed and the answer is still full', async () => {
    const { service, put } = over({ result: many(MAX_SUGGESTIONS + MAX_DISMISSED_SUGGESTIONS) });
    await service.runScan();
    put({
      dismissed: Array.from({ length: MAX_DISMISSED_SUGGESTIONS }, (_, n) => `${HOME}/r${String(n).padStart(4, '0')}`),
    });
    expect((await service.answer()).suggestions).toHaveLength(MAX_SUGGESTIONS);
  });
});

describe('the clean-up after a scan (findings 3 and 7)', () => {
  test('a ferret folder remembered while the clean-up waits is kept; only the folders looked at and found gone are removed', async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { service, file, put } = over({
      isDirectory: async path => {
        await gate;
        return path !== `${HOME}/gone`;
      },
    });
    put({ seen: [`${HOME}/gone`, `${HOME}/kept`] });
    const running = service.runScan();
    await new Promise(resolve => setTimeout(resolve, 5));
    await service.markSeen(`${HOME}/new`);
    release?.();
    await running;
    expect(file().seen).toEqual([`${HOME}/kept`, `${HOME}/new`]);
  });

  test('the clean-up looks at few folders at a time and starts none once its time is spent', async () => {
    const asked: string[] = [];
    let spent = false;
    const seen = Array.from({ length: 40 }, (_, n) => `${HOME}/s${n}`);
    const { service, file, put } = over({
      isDirectory: async path => {
        asked.push(path);
        spent = true;
        return false;
      },
      bound: (_signal, work) => (work === 'cleanup' ? { expired: () => spent, within: work2 => work2 } : UNBOUNDED),
    });
    put({ seen });
    await service.runScan();
    // One batch was looked at (all found gone and removed); the clock was spent, so the rest were not started.
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.length).toBeLessThan(40);
    expect(file().seen).toEqual(seen.slice(asked.length));
  });

  test('a look that is stuck is given up on and its folder stays', async () => {
    const { service, file, put } = over({
      isDirectory: () => new Promise<boolean>(() => undefined),
      bound: (_signal, work) =>
        work === 'cleanup'
          ? {
              expired: () => false,
              within: w => Promise.race([w, new Promise<undefined>(r => setTimeout(() => r(undefined), 10))]),
            }
          : UNBOUNDED,
    });
    put({ seen: [`${HOME}/hung`] });
    await service.runScan();
    expect(file().seen).toEqual([`${HOME}/hung`]);
  });

  test("the job's signal reaches both the scan and the clean-up", async () => {
    const signals: [AbortSignal, string][] = [];
    const controller = new AbortController();
    const { service } = over({
      bound: (signal, work) => {
        signals.push([signal, work]);
        return UNBOUNDED;
      },
    });
    await service.runScan(controller.signal);
    expect(signals).toEqual([
      [controller.signal, 'scan'],
      [controller.signal, 'cleanup'],
    ]);
  });
});
