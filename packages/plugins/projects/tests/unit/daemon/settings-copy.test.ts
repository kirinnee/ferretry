import { describe, expect, test } from 'bun:test';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import type { CallContext, StatePort } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import {
  MAX_PENDING_COPIES,
  COPY_REFUSED_SETTINGS,
  type ProjectId,
  type SettingsProposalsFile,
  ProjectIdSchema,
} from '../../../contract/index.ts';
import {
  proposalClearRoute,
  proposalPutRoute,
  proposalReadRoute,
} from '../../../daemon/features/settings-copy/routes.ts';
import { settingsCopyFeature } from '../../../daemon/features/settings-copy/index.ts';
import { SettingsProposals } from '../../../daemon/features/settings-copy/service.ts';
import { fakeMachine, registryOver } from './support.ts';

const NOW = '2026-12-18T10:00:00.000Z' as Instant;

/** The state port as one in-memory file, with a switch that makes it damaged. */
const memoryState = (damaged = false) => {
  let held: SettingsProposalsFile | undefined;
  const state = {
    read: async () => (damaged ? { ok: false } : { ok: true, value: held }),
    update: async (_file: unknown, change: (current: SettingsProposalsFile | undefined) => SettingsProposalsFile) => {
      if (damaged) return { ok: false };
      const next = change(held);
      if (next !== held) held = next;
      return { ok: true, value: held };
    },
  } as unknown as StatePort;
  return { state, file: () => held };
};

const FILE_PROJECTS = 'consent:\n  merge: ask\n';
const FILE_LOOPS = '# yaml-language-server: $schema=../.schema/loop-projects--item.json\nreview:\n  rounds: 2\n';
const request = (over: Record<string, unknown> = {}) => ({
  from: 'laptop',
  files: [{ collection: 'projects', text: FILE_PROJECTS }],
  ...over,
});

const callWith = (body: unknown, params: Record<string, string>, query: Record<string, string> = {}): CallContext =>
  ({
    request: {
      text: async () => JSON.stringify(body),
      query: new Map(Object.entries(query).map(([key, value]) => [key, [value]])),
    },
    params: new Map(Object.entries(params)),
  }) as unknown as CallContext;
const failure = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    return error as { status: number; code: string; message: string };
  }
  throw new Error('the route answered');
};

let counter = 0;
/** A fresh revision id on every call, like the daemon's random one. */
const revisions = () => () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;

const setup = async (damaged = false) => {
  const world = registryOver(fakeMachine(['/home/me/work/alpha']));
  const made = await world.registry.register({ kind: 'existing-folder', path: '/home/me/work/alpha' });
  if (!made.ok) throw new Error('not registered');
  const memory = memoryState(damaged);
  const proposals = new SettingsProposals({ state: memory.state, now: () => NOW, newRevision: revisions() });
  const lines: AuditDraft[] = [];
  const deps = {
    record: () => async (draft: AuditDraft) => {
      lines.push(draft);
    },
    log: { error: () => undefined },
  };
  return { ...world, id: made.value.id, memory, proposals, lines, deps };
};

describe('SettingsProposals', () => {
  test('refuses a file that fails the Projects schema with a plain 422 and keeps no proposal', async () => {
    const { proposals, id, memory, registry, deps } = await setup();
    const body = request({
      files: [{ collection: 'projects', text: 'defaults: {runtime: 2}\n' }],
    });
    const result = await proposals.hold(id, body as never);
    expect(result).toEqual({
      ok: false,
      error: { status: 422, code: 'settings_copy_refused', message: `projects: ${COPY_REFUSED_SETTINGS}` },
    });
    const route = proposalPutRoute(registry, proposals, deps);
    const error = await failure(() => route(callWith(body, { id })));
    expect(error.status).toBe(422);
    expect(error.message).toBe(`projects: ${COPY_REFUSED_SETTINGS}`);
    expect(memory.file()).toBeUndefined();
  });
  test('resolves a scalar setup key and a reused anchor name before holding the same checked data', async () => {
    const { proposals, id } = await setup();
    for (const text of [
      'defaults:\n  runtime: &key setup\n*key :\n  completedAt: 2026-12-01T10:00:00.000Z\n',
      'defaults: &same {runtime: main}\nsetup: &same {}\nrepos: *same\n',
      'setup: &empty {}\nrepos: *empty\ndefaults:\n  runtime: main\n',
    ]) {
      const held = await proposals.hold(id, request({ files: [{ collection: 'projects', text }] }) as never);
      expect(held.ok).toBe(true);
      const kept = (await proposals.get(id))?.files[0]?.text ?? '';
      expect(kept).not.toContain('completedAt');
      expect(kept).not.toContain('&');
      expect(kept).not.toContain('*');
      expect(kept).toContain('runtime:');
    }
  });
  test('holds a proposal, stamps when it arrived, and gives it back', async () => {
    const { proposals, id } = await setup();
    expect(await proposals.get(id)).toBeUndefined();
    const held = await proposals.hold(
      id,
      request({
        files: [
          { collection: 'projects', text: FILE_PROJECTS },
          { collection: 'loop-projects', text: FILE_LOOPS },
        ],
      }) as never,
    );
    expect(held.ok).toBe(true);
    expect((await proposals.get(id))?.receivedAt).toBe(NOW);
    expect((await proposals.get(id))?.files.map(file => file.collection)).toEqual(['projects', 'loop-projects']);
  });

  test('a newer proposal replaces the older one for the same project', async () => {
    const { proposals, id, memory } = await setup();
    await proposals.hold(id, request() as never);
    await proposals.hold(id, request({ from: 'box' }) as never);
    expect(memory.file()?.proposals).toHaveLength(1);
    expect((await proposals.get(id))?.from).toBe('box');
  });

  test('a file that may hold a credential refuses the whole proposal, says which, and never repeats the value', async () => {
    const { proposals, id, memory } = await setup();
    const held = await proposals.hold(
      id,
      request({
        files: [
          { collection: 'projects', text: FILE_PROJECTS },
          { collection: 'loop-projects', text: 'review:\n  api_key: sk-live-0123456789abcdef0123456789\n' },
        ],
      }) as never,
    );
    expect(held.ok).toBe(false);
    if (held.ok) return;
    expect(held.error.status).toBe(422);
    expect(held.error.message).toContain('loop-projects');
    expect(held.error.message).not.toContain('sk-live');
    expect(memory.file()).toBeUndefined();
  });

  test('keeps the setup out of what it holds, whatever the sender sent: the target still asks for its account', async () => {
    const { proposals, id } = await setup();
    const text = 'consent:\n  merge: ask\nsetup:\n  completedAt: 2026-12-01T10:00:00.000Z\n';
    const held = await proposals.hold(id, request({ files: [{ collection: 'projects', text }] }) as never);
    expect(held.ok).toBe(true);
    const kept = (await proposals.get(id))?.files[0]?.text ?? '';
    expect(kept).toContain('merge: ask');
    expect(kept).not.toContain('setup');
    expect(kept).not.toContain('completedAt');
  });

  test('a ${secret:NAME} pointer travels as the pointer it is', async () => {
    const { proposals, id } = await setup();
    const held = await proposals.hold(
      id,
      request({
        files: [{ collection: 'loop-projects', text: 'review:\n  api_key: ${secret:REVIEW_KEY}\n' }],
      }) as never,
    );
    expect(held.ok).toBe(true);
  });

  test('a text that does not read as YAML is refused', async () => {
    const { proposals, id } = await setup();
    const held = await proposals.hold(
      id,
      request({ files: [{ collection: 'projects', text: 'a: [unclosed\n' }] }) as never,
    );
    expect(held.ok).toBe(false);
  });

  test('holds no more than the cap of projects, and says so; a project already held may still be replaced', async () => {
    const { proposals, id, memory } = await setup();
    const others = Array.from({ length: MAX_PENDING_COPIES }, (_, index) => ({
      project: ProjectIdSchema.parse(`00000000-0000-4000-8000-${String(index + 5000).padStart(12, '0')}`),
      proposal: {
        from: 'x',
        receivedAt: NOW,
        revision: revisions()(),
        files: [{ collection: 'projects' as const, text: FILE_PROJECTS }],
      },
    }));
    await memory.state.update({} as never, () => ({ format: 1, proposals: others }) as never);
    const refused = await proposals.hold(id, request() as never);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.status).toBe(429);
    const replaced = await proposals.hold(others[0]?.project as ProjectId, request() as never);
    expect(replaced.ok).toBe(true);
  });

  test('clears only the revision the owner reviewed: a newer proposal that replaced it stays held', async () => {
    const { proposals, id } = await setup();
    await proposals.hold(id, request() as never);
    const reviewed = (await proposals.get(id))?.revision as string;
    // A newer proposal arrives while the owner is reading the first.
    await proposals.hold(id, request({ from: 'tablet' }) as never);

    expect(await proposals.clear(id, reviewed)).toBe(false);
    const held = await proposals.get(id);
    expect(held?.from).toBe('tablet');
    expect(await proposals.clear(id, held?.revision as string)).toBe(true);
    expect(await proposals.get(id)).toBeUndefined();
  });

  test('two proposals received in the same millisecond have their own revisions: the reviewed one cannot delete the newer', async () => {
    // The clock is frozen (NOW for both), so a time-based identity could not tell them apart.
    const { proposals, id } = await setup();
    await proposals.hold(id, request({ from: 'laptop' }) as never);
    const first = await proposals.get(id);
    await proposals.hold(id, request({ from: 'tablet' }) as never);
    const second = await proposals.get(id);
    expect(first?.receivedAt).toBe(second?.receivedAt);
    expect(first?.revision).not.toBe(second?.revision);

    expect(await proposals.clear(id, first?.revision as string)).toBe(false);
    expect((await proposals.get(id))?.from).toBe('tablet');
  });

  test('clears what is held, and says whether there was anything', async () => {
    const { proposals, id } = await setup();
    expect(await proposals.clear(id)).toBe(false);
    await proposals.hold(id, request() as never);
    expect(await proposals.clear(id)).toBe(true);
    expect(await proposals.get(id)).toBeUndefined();
  });

  test('a damaged file throws on every call: nothing is guessed', async () => {
    const { proposals, id } = await setup(true);
    await expect(proposals.get(id)).rejects.toThrow('damaged');
    await expect(proposals.hold(id, request() as never)).rejects.toThrow('damaged');
    await expect(proposals.clear(id)).rejects.toThrow('damaged');
  });
});

describe('settingsCopyFeature', () => {
  test('answers the three routes, and takes what was held for a removed project with it (never failing the removal)', async () => {
    const { registry, id, memory, deps } = await setup();
    const feature = settingsCopyFeature({ state: memory.state, clock: { now: () => NOW } } as never, registry, deps);
    expect(Object.keys(feature.routes).sort()).toEqual([
      'DELETE /v1/projects/:id/settings-proposal',
      'GET /v1/projects/:id/settings-proposal',
      'PUT /v1/projects/:id/settings-proposal',
    ]);
    await feature.routes['PUT /v1/projects/:id/settings-proposal']?.(callWith(request(), { id }));
    expect(memory.file()?.proposals).toHaveLength(1);
    await feature.onRemoved(id);
    expect(memory.file()?.proposals).toEqual([]);
    const damaged = await setup(true);
    const broken = settingsCopyFeature(
      { state: damaged.memory.state, clock: { now: () => NOW } } as never,
      damaged.registry,
      damaged.deps,
    );
    await broken.onRemoved(damaged.id);
  });
});

describe('the settings-proposal routes', () => {
  test('PUT holds the proposal, writes one audit line by id, and GET then DELETE read and clear it', async () => {
    const { registry, proposals, deps, lines, id } = await setup();
    const put = proposalPutRoute(registry, proposals, deps);
    const put1 = await put(callWith(request(), { id }));
    expect(put1.status).toBe(200);
    expect(JSON.parse(String(put1.body)).proposal.from).toBe('laptop');
    expect(lines.map(line => [String(line.event), line.subject])).toEqual([['project.settings-proposed', id]]);

    const read = await proposalReadRoute(registry, proposals)(callWith(null, { id }));
    expect(JSON.parse(String(read.body)).proposal.files).toHaveLength(1);

    const clear = proposalClearRoute(registry, proposals, deps);
    const reviewed = { revision: (await proposals.get(id))?.revision as string };
    await clear(callWith(null, { id }, reviewed));
    await clear(callWith(null, { id }, reviewed));
    expect(JSON.parse(String((await proposalReadRoute(registry, proposals)(callWith(null, { id }))).body))).toEqual({
      proposal: null,
    });
    // The repeat found nothing, so it wrote no line.
    expect(lines.map(line => String(line.event))).toEqual([
      'project.settings-proposed',
      'project.settings-proposal-cleared',
    ]);
  });

  test('Discard names the revision it reviewed: none is a 400, an older one drops nothing and answers the held one', async () => {
    const { registry, proposals, deps, lines, id } = await setup();
    await proposalPutRoute(registry, proposals, deps)(callWith(request(), { id }));
    const clear = proposalClearRoute(registry, proposals, deps);
    expect((await failure(() => clear(callWith(null, { id })))).status).toBe(400);
    expect(await proposals.get(id)).toBeDefined();

    const stale = await clear(callWith(null, { id }, { revision: '00000000-0000-4000-8000-ffffffffffff' }));
    expect(JSON.parse(String(stale.body)).proposal.from).toBe('laptop');
    expect(lines.map(line => String(line.event))).toEqual(['project.settings-proposed']);
    expect(await proposals.get(id)).toBeDefined();
  });

  test('a raw secret is a 422 and no audit line; a missing project is a 404; a bad id is a 400; a bad body is a 400', async () => {
    const { registry, proposals, deps, lines, id } = await setup();
    const put = proposalPutRoute(registry, proposals, deps);
    const secret = request({
      files: [{ collection: 'projects', text: 'x:\n  token: ghp_0123456789abcdef0123456789abcdef0123\n' }],
    });
    expect((await failure(() => put(callWith(secret, { id })))).status).toBe(422);
    const missing = '99999999-9999-4999-8999-999999999999';
    expect((await failure(() => put(callWith(request(), { id: missing })))).status).toBe(404);
    expect((await failure(() => proposalReadRoute(registry, proposals)(callWith(null, { id: missing })))).status).toBe(
      404,
    );
    expect(
      (await failure(() => proposalClearRoute(registry, proposals, deps)(callWith(null, { id: missing })))).status,
    ).toBe(404);

    expect((await failure(() => put(callWith(request(), { id: 'nope' })))).status).toBe(400);
    expect((await failure(() => put(callWith({ from: 'x', files: [] }, { id })))).status).toBe(400);
    expect(
      (
        await failure(() =>
          put(
            callWith(
              request({
                files: [
                  { collection: 'projects', text: 'a: 1' },
                  { collection: 'projects', text: 'b: 1' },
                ],
              }),
              { id },
            ),
          ),
        )
      ).status,
    ).toBe(400);
    expect(lines).toEqual([]);
  });

  test('refuses a proposal for an archived project with a plain sentence, and holds nothing', async () => {
    const { registry, proposals, deps, lines, id, memory } = await setup();
    await registry.archive(id);
    const put = proposalPutRoute(registry, proposals, deps);
    const refused = await failure(() => put(callWith(request(), { id })));
    expect([refused.status, refused.code]).toEqual([422, 'project_archived']);
    expect(refused.message).toContain('archived');
    expect(memory.file()).toBeUndefined();
    expect(lines).toEqual([]);
  });

  test('a full machine answers 429; a missing audit door and a failing one never undo the hold', async () => {
    const { registry, proposals, id, memory } = await setup();
    const noGate = { record: () => undefined, log: { error: () => undefined } };
    expect((await proposalPutRoute(registry, proposals, noGate)(callWith(request(), { id }))).status).toBe(200);
    const logged: unknown[] = [];
    const failing = {
      record: () => async () => {
        throw new Error('disk');
      },
      log: { error: (...args: unknown[]) => void logged.push(args) },
    };
    expect((await proposalPutRoute(registry, proposals, failing)(callWith(request(), { id }))).status).toBe(200);
    expect(logged).toHaveLength(1);
    const others = Array.from({ length: MAX_PENDING_COPIES }, (_, index) => ({
      project: `00000000-0000-4000-8000-${String(index + 5000).padStart(12, '0')}`,
      proposal: {
        from: 'x',
        receivedAt: NOW,
        revision: revisions()(),
        files: [{ collection: 'projects', text: FILE_PROJECTS }],
      },
    }));
    await memory.state.update({} as never, () => ({ format: 1, proposals: others }) as never);
    const full = await failure(() => proposalPutRoute(registry, proposals, noGate)(callWith(request(), { id })));
    expect([full.status, full.code]).toEqual([429, 'settings_copy_full']);
  });
});
