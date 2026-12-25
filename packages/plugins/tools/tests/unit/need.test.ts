import { describe, expect, test } from 'bun:test';
import type { ApplyingAnswer, OwnerReach } from '@ferretry/core-asks/contract/v2';
import { COULD_NOT_PASS_ON } from '@ferretry/core-vault/contract';
import { CHANGED_SINCE, type ProjectToolsFile, type ToolRequestApproval } from '../../contract/index.ts';
import { AsksNeeds } from '../../daemon/adapters/asks-needs.ts';
import { installApproval } from '../../daemon/lib/need-install.ts';
import { NeedApply } from '../../daemon/lib/need-apply.ts';
import { needKey, parseNeedKey } from '../../daemon/lib/need-key.ts';
import { ToolNeedService } from '../../daemon/lib/need-service.ts';
import { type NeedRaised, type NeedRequest, ToolsRefused } from '../../daemon/lib/ports.ts';
import { addRequest, ID_A, manifest, ownerByPath, skill, world } from './support.ts';

describe('the raise key', () => {
  test('carries the project, the tool and the round, and reads back only its own shape', () => {
    const key = needKey(ID_A, 'jq', 2);
    expect(key).toBe(`tools.need:${ID_A}:jq:2`);
    expect(parseNeedKey(key)).toEqual({ project: ID_A, tool: 'jq' });
    for (const other of [undefined, '', 'mcp.repo-files:abc', `tools.need:not-a-uuid:jq:1`, `tools.need:${ID_A}:jq:0`])
      expect(parseNeedKey(other)).toBeUndefined();
    expect(parseNeedKey(needKey(ID_A, 'jq', 250))).toEqual({ project: ID_A, tool: 'jq' });
  });
});

/** A service on the real `ToolsService` fakes: the folder of a ferret, and an agenda that records what it was asked. */
function needWorld(
  over: {
    folder?: string | undefined;
    raised?: NeedRaised;
    reach?: OwnerReach | 'unreadable' | 'throws';
    pass?: 'fails';
  } = {},
) {
  const passed: { ferret: string; question: string }[] = [];
  const w = world();
  const raised: NeedRequest[] = [];
  const need = new ToolNeedService({
    projects: async () => [{ id: ID_A, name: 'ferretry', path: '/work/ferretry' }],
    projectOf: ownerByPath([{ id: ID_A, name: 'ferretry', path: '/work/ferretry' }]),
    packages: w.packages,
    installs: w.installs,
    workFolder: async () => ('folder' in over ? over.folder : '/work/ferretry/src'),
    ownerReach: async () => {
      if (over.reach === 'throws') throw new Error('directory down');
      return over.reach === 'unreadable' ? undefined : (over.reach ?? { allowed: true as const });
    },
    passToOwner: async (ferret, question) => {
      if (over.pass === 'fails') throw new Error('the agenda is paused');
      passed.push({ ferret, question });
    },
    offer: async () => ({ refused: 'no update is asked for here' }),
    asks: {
      raise: async request => {
        raised.push(request);
        return over.raised ?? { ask: 'A3', repeat: false };
      },
    },
  });
  return { ...w, need, raised, passed };
}

describe('a ferret needs a tool', () => {
  test('a known tool the project lacks raises one ask naming the ferret, the project and the reason', async () => {
    const w = needWorld();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    expect(await w.need.need('f1', { tool: 'aws', why: 'list buckets' })).toEqual({ ask: 'A3', repeat: false });
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]).toMatchObject({ tool: 'aws', ferret: 'f1', why: 'list buckets', project: { id: ID_A } });
    expect(w.raised[0]?.about.join(' ')).toContain('AWS (aws)');
    expect(w.raised[0]?.about.join(' ')).toContain('AWS_SSO_START_URL');
    expect(w.raised[0]?.about.join(' ')).toContain('signs in with oauth');
    expect(w.installs.files.has(ID_A)).toBe(false);
  });

  test('the ask a person approves from carries the full address, hash, skill and secret names, before any approval', async () => {
    const w = needWorld();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    await w.need.need('f1', { tool: 'aws', why: 'list buckets' });
    const pkg = manifest();
    const shown = w.raised[0]?.about.join('\n') ?? '';
    for (const words of [pkg.flake.ref, pkg.flake.lock, pkg.skill, 'AWS_SSO_START_URL', 'AWS_AWS_AWS_PROFILE'])
      expect(shown).toContain(words);
    expect(shown).toContain('names only');
  });

  test('a tool with no secrets says so, and a repeat is whatever the agenda answered', async () => {
    const w = needWorld({ raised: { ask: 'A3', repeat: true } });
    await w.packages.put(
      manifest({ name: 'jq', secrets: [], setup: { kind: 'none' }, title: undefined, describe: undefined }),
      [],
    );
    expect(await w.need.need('f1', { tool: 'jq', why: 'x' })).toEqual({ ask: 'A3', repeat: true });
    expect(w.raised[0]?.about.join(' ')).toContain('needs no secrets');
    expect(w.raised[0]?.about.join(' ')).toContain('works as soon as it is installed');
    expect(w.raised[0]?.about).toContain('jq (jq)');
  });

  test('a refusal of the agenda is passed on in its own sentence', async () => {
    const w = needWorld({ raised: { refused: 'that ferret already has the most open asks it may (20)' } });
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    expect(await w.need.need('f1', { tool: 'aws', why: 'x' })).toEqual({
      refused: 'that ferret already has the most open asks it may (20)',
    });
  });

  test('a tool that is not a package on this machine is refused with a sentence, and nothing is asked', async () => {
    const w = needWorld();
    const answer = await w.need.need('f1', { tool: 'ghost', why: 'x' });
    expect(answer).toMatchObject({ refused: expect.stringContaining('no tool ghost is known on this machine') });
    expect(w.raised).toEqual([]);
  });

  test('a tool the project has installed already is said so; a person, an unplaced ferret or a folder in no project is refused', async () => {
    const w = needWorld();
    await w.service.add(addRequest());
    expect(await w.need.need('f1', { tool: 'aws', why: 'x' })).toEqual({
      installed: true,
      tool: 'aws',
      project: { id: ID_A, name: 'ferretry' },
    });
    expect(await w.need.need(undefined, { tool: 'aws', why: 'x' })).toMatchObject({
      refused: expect.stringContaining('fy tool add'),
    });
    expect(await needWorld({ folder: undefined }).need.need('f1', { tool: 'aws', why: 'x' })).toMatchObject({
      refused: expect.stringContaining('no registered project'),
    });
    expect(await needWorld({ folder: '/elsewhere' }).need.need('f1', { tool: 'aws', why: 'x' })).toMatchObject({
      refused: expect.stringContaining('no registered project'),
    });
    expect(w.raised).toEqual([]);
  });
});

const owner = 'host';
const answerOf = (over: Partial<ApplyingAnswer> & { effect?: string } = {}): ApplyingAnswer =>
  ({
    answerId: 'an_000000000000000000000000',
    ask: 'A3',
    by: owner,
    at: '2026-12-19T12:00:00.000Z',
    raiseKey: needKey(ID_A, 'aws', 1),
    ...over,
    answer: { effect: over.effect ?? 'approve' },
  }) as unknown as ApplyingAnswer;

function applyWorld() {
  const w = world();
  const apply = new NeedApply({
    packages: w.packages,
    installs: w.installs,
    add: async (request, approval) => await w.service.add(request, { approve: approval }),
    asked: async () => installApproval(manifest(), skill()),
    update: async () => Promise.reject(new Error('no update is approved here')),
  });
  return { ...w, apply };
}

describe('the owner answers a tool request', () => {
  test('Approve installs the tool into the ferret’s project under its own name, through the add path', async () => {
    const w = applyWorld();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    const before = w.installs.writes;
    expect(await w.apply.apply(answerOf())).toBe('applied');
    const file = w.installs.files.get(ID_A) as ProjectToolsFile;
    expect(Object.keys(file.tools.aws?.installs ?? {})).toEqual(['aws']);
    // Answering twice installs nothing a second time.
    expect(await w.apply.apply(answerOf())).toBe('applied');
    expect(w.installs.writes).toBe(before + 1);
  });

  test('Approve refuses a missing record, a changed flake, skill, secret slot or inherited project pin', async () => {
    for (const change of ['record', 'flake', 'skill', 'secrets', 'pin']) {
      const w = world();
      const pkg = manifest();
      await w.service.add(addRequest({ project: 'liftoff-infra' }));
      let approved: ToolRequestApproval | undefined = installApproval(pkg, skill());
      if (change === 'record') approved = undefined;
      if (change === 'flake')
        await w.packages.put({ ...pkg, flake: { ...pkg.flake, ref: 'github:example/another' } }, skill());
      if (change === 'skill') await w.packages.put(pkg, [{ path: 'SKILL.md', content: 'changed instructions' }]);
      if (change === 'secrets') await w.packages.put({ ...pkg, secrets: [] }, skill());
      if (change === 'pin')
        w.installs.files.set(ID_A, {
          tools: { aws: { installs: {}, pin: { rev: 'b'.repeat(40), lock: pkg.flake.lock, version: '2' } } },
        });
      const apply = new NeedApply({
        packages: w.packages,
        installs: w.installs,
        asked: async () => approved,
        add: async (request, approval) => await w.service.add(request, { approve: approval }),
        update: async () => {
          throw new Error('not an update');
        },
      });
      const before = w.installs.writes;
      expect(await apply.apply(answerOf())).toEqual({
        refused: `${CHANGED_SINCE}. Choose Reject; the ferret can ask again.`,
      });
      expect(w.installs.writes).toBe(before);
    }
  });

  test('a package changed between the answer check and locked add is refused', async () => {
    const w = world();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    const apply = new NeedApply({
      packages: w.packages,
      installs: w.installs,
      asked: async () => installApproval(manifest(), skill()),
      add: async (request, approval) => {
        await w.packages.put(manifest({ bin: 'different' }), skill());
        return await w.service.add(request, { approve: approval });
      },
      update: async () => {
        throw new Error('not an update');
      },
    });
    expect(await apply.apply(answerOf())).toMatchObject({ refused: expect.stringContaining(CHANGED_SINCE) });
    expect(w.installs.files.has(ID_A)).toBeFalse();
  });

  test('Reject installs nothing', async () => {
    const w = applyWorld();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    for (const effect of ['reject', 'dismiss']) expect(await w.apply.apply(answerOf({ effect }))).toBe('applied');
    expect(w.installs.files.has(ID_A)).toBe(false);
  });

  test('only the owner allows: a lead ferret, another effect or another ask is refused in a sentence', async () => {
    const w = applyWorld();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    expect(await w.apply.apply(answerOf({ by: 'lead-ferret' }))).toEqual({ refused: 'only you can allow a tool' });
    expect(await w.apply.apply(answerOf({ by: 'device:abc' }))).toBe('applied');
    expect(await w.apply.apply(answerOf({ effect: 'good' }))).toEqual({ refused: 'answer Approve or Reject' });
    expect(await w.apply.apply(answerOf({ raiseKey: 'mcp.repo-files:x' }))).toEqual({
      refused: 'this ask is not a request for a tool',
    });
  });

  test('a tool that is gone, a held write and a refused add leave the ask open with a sentence', async () => {
    const w = applyWorld();
    expect(await w.apply.apply(answerOf())).toMatchObject({ refused: expect.stringContaining('no longer a tool') });
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    w.installs.holdNext.add(ID_A);
    expect(await w.apply.apply(answerOf())).toMatchObject({ refused: expect.stringContaining('waits for the owner') });
    const otherProject = answerOf({ raiseKey: needKey('33333333-3333-4333-8333-333333333333', 'aws', 1) });
    expect(await w.apply.apply(otherProject)).toMatchObject({ refused: expect.stringContaining('no project') });
    w.installs.heldProjects.clear();
    w.installs.refuse = new ToolsRefused(409, 'the file changed');
    expect(await w.apply.apply(answerOf())).toEqual({ refused: 'the file changed' });
  });

  test('a fault that is not a refusal is not hidden', async () => {
    const w = applyWorld();
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    const broken = new NeedApply({
      packages: w.packages,
      installs: w.installs,
      add: async () => Promise.reject(new Error('disk gone')),
      asked: async () => installApproval(manifest(), skill()),
      update: async () => Promise.reject(new Error('disk gone')),
    });
    await expect(broken.apply(answerOf())).rejects.toThrow('disk gone');
  });
});

describe('rounds of one tool and project', () => {
  test('25 closed asks do not stop a new one: the next free round is raised, and a repeat finds it', async () => {
    const closed = new Set(Array.from({ length: 25 }, (_, n) => needKey(ID_A, 'jq', n + 1)));
    const raisedKeys: string[] = [];
    const asks = {
      find: async ({ key }: { key: string }) => ({
        rows: closed.has(key)
          ? [{ id: `closed-${key}`, state: 'answered' }]
          : raisedKeys.includes(key)
            ? [{ id: 'new-ask', state: 'open' }]
            : [],
      }),
      raise: async (_ask: unknown, { raiseKey }: { raiseKey: string }) => {
        raisedKeys.push(raiseKey);
        return 'new-ask';
      },
    } as unknown as ConstructorParameters<typeof AsksNeeds>[0];
    const request: NeedRequest = {
      project: { id: ID_A, name: 'ferretry', path: '/work/ferretry' },
      tool: 'jq',
      ferret: 'f1',
      why: 'parse',
      about: [],
    };
    const needs = new AsksNeeds(asks, { put: async () => undefined });
    expect(await needs.raise(request)).toEqual({ ask: 'new-ask', repeat: false });
    expect(raisedKeys).toEqual([needKey(ID_A, 'jq', 26)]);
    expect(await needs.raise(request)).toEqual({ ask: 'new-ask', repeat: true });
  });
});

describe('a ferret that works by itself does not ask the owner for a tool', () => {
  const byItself: OwnerReach = {
    allowed: false,
    sentence:
      'You work by yourself, so you do not ask the owner. Tell your lead, with the whole question: fy send lead-1 "…"',
    lead: 'lead-1',
    interactiveAbove: true,
  };

  test("is refused with the lead's command and the words to say, and raises nothing", async () => {
    const w = needWorld({ reach: byItself });
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    const answer = await w.need.need('f1', { tool: 'aws', why: 'list buckets' });
    expect(answer).toHaveProperty('refused');
    const said = (answer as { refused: string }).refused;
    expect(said).toContain('fy send lead-1');
    expect(said).toContain('allow the tool aws: list buckets');
    expect(w.raised).toEqual([]);
  });

  test('an update wish is refused the same way, naming the update', async () => {
    const w = needWorld({ reach: byItself });
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    const answer = await w.need.need('f1', { tool: 'aws', why: 'newer', update: true });
    expect((answer as { refused: string }).refused).toContain('to be updated');
    expect(w.raised).toEqual([]);
  });

  test('with no lead above it is refused too, and when the rule cannot be read', async () => {
    const alone: OwnerReach = {
      allowed: false,
      sentence: 'You work by yourself, and no ferret above you can pass it on.',
      interactiveAbove: false,
    };
    for (const reach of [alone, 'unreadable', 'throws'] as const) {
      const w = needWorld({ reach });
      await w.service.add(addRequest({ project: 'liftoff-infra' }));
      const answer = await w.need.need('f1', { tool: 'aws', why: 'list buckets' });
      expect(answer).toHaveProperty('refused');
      expect(w.raised).toEqual([]);
    }
  });

  test('a tool that is installed already answers installed, whoever asks: nothing is refused and nobody is asked', async () => {
    const w = needWorld({ reach: byItself });
    await w.service.add(addRequest());
    const answer = await w.need.need('f1', { tool: 'aws', why: 'list buckets' });
    expect(answer).toMatchObject({ installed: true, tool: 'aws' });
    expect(w.raised).toEqual([]);
  });

  test("with no lead above, the ask is passed on as Ferretry's own item and the ferret reads that; with a lead nothing is passed", async () => {
    const alone: OwnerReach = {
      allowed: false,
      sentence: 'You work by yourself, and no ferret above you can pass it on.',
      interactiveAbove: false,
    };
    const w = needWorld({ reach: alone });
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    const answer = await w.need.need('f1', { tool: 'aws', why: 'list buckets' });
    expect(answer).toEqual({ refused: alone.sentence });
    expect(w.passed).toHaveLength(1);
    expect(w.passed[0]?.ferret).toBe('f1');
    expect(w.passed[0]?.question).toContain('allow the tool aws: list buckets');
    expect(w.raised).toEqual([]);
    const lead = needWorld({ reach: byItself });
    await lead.service.add(addRequest({ project: 'liftoff-infra' }));
    await lead.need.need('f1', { tool: 'aws', why: 'x' });
    expect(lead.passed).toEqual([]);
    const failing = needWorld({ reach: alone, pass: 'fails' });
    await failing.service.add(addRequest({ project: 'liftoff-infra' }));
    expect(await failing.need.need('f1', { tool: 'aws', why: 'x' })).toEqual({ refused: COULD_NOT_PASS_ON });
  });

  test("the owner's own interactive ferret asks as today", async () => {
    const w = needWorld({ reach: { allowed: true } });
    await w.service.add(addRequest({ project: 'liftoff-infra' }));
    expect(await w.need.need('f1', { tool: 'aws', why: 'list buckets' })).toEqual({ ask: 'A3', repeat: false });
  });
});
