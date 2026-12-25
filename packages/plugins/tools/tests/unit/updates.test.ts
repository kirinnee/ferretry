import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import {
  approvalMark,
  CHANGED_SINCE,
  nixpkgsAttribute,
  pinLoosens,
  pinnedFlake,
  projectFlakes,
  type ProjectToolsFile,
  type ToolApproval,
  type ToolPin,
} from '../../contract/index.ts';
import { buildAhead } from '../../daemon/lib/build-ahead.ts';
import { NeedApply } from '../../daemon/lib/need-apply.ts';
import { needKey, parseNeedKey } from '../../daemon/lib/need-key.ts';
import { openNeeds } from '../../daemon/lib/need-list.ts';
import { ToolNeedService } from '../../daemon/lib/need-service.ts';
import { PackageSearch } from '../../daemon/lib/package-search.ts';
import type { FlakeState, NeedRequest, ProgramLocated, ToolFlake } from '../../daemon/lib/ports.ts';
import { runToolCommand } from '../../daemon/lib/run-command.ts';
import { type ListedEntry, ToolUpdates } from '../../daemon/lib/update/updates.ts';
import { ID_A, ID_B, LOCK, manifest, ownerByPath, PROJECTS, skill, world } from './support.ts';

const FERRETRY = PROJECTS[0] as (typeof PROJECTS)[number];
const NEW_LOCK = `sha256-${'B'.repeat(43)}=`;
const REV = 'a'.repeat(40);
const NEXT = 'b'.repeat(40);
const at = (rev: string) => `github:NixOS/nixpkgs/${rev}#jq`;
const pin = (rev: string, version: string, lock = NEW_LOCK): ToolPin => ({ rev, lock, version });

const jq = manifest({ name: 'jq', flake: { ref: 'nixpkgs#jq', lock: LOCK }, secrets: [], setup: { kind: 'none' } });

/** A world where jq (from nixpkgs, at 1.7.1) is installed in ferretry and the Nix list holds 1.8.0 at `REV`. */
async function updateWorld() {
  const w = world();
  const prepared: string[] = [];
  const states = new Map<string, FlakeState>();
  const versions = new Map<string, string>([
    ['nixpkgs#jq', '1.7.1'],
    [at(REV), '1.8.0'],
    [at(NEXT), '1.9.0'],
  ]);
  const listed: { current: ListedEntry } = { current: { pin: REV, entry: { attr: 'jq', version: '1.8.0' } } };
  const locked: { refused?: string; meanwhile?: () => void } = {};
  /** What the kept builds know of a version, asked before Nix. */
  const keptVersions = new Map<string, string>();
  const updates = new ToolUpdates({
    packages: w.packages,
    installs: w.installs,
    projects: async () => PROJECTS,
    list: async () => listed.current,
    facts: {
      version: async flake => versions.get(flake.ref),
      lock: async () => {
        locked.meanwhile?.();
        return locked.refused === undefined ? { lock: NEW_LOCK } : { refused: locked.refused };
      },
    },
    programs: {
      prepare: flake => void prepared.push(flake.ref),
      state: flake => states.get(flake.ref) ?? { state: 'ready' },
    },
    change: async (project, work) => await w.service.change(project, work),
    kept: { ready: Promise.resolve(), version: flake => keptVersions.get(flake.ref) },
  });
  w.moves.current = updates;
  await w.service.add({ project: 'ferretry', as: 'main', package: { manifest: jq, skill: skill() } });
  const entry = (project = ID_A) => w.installs.files.get(project)?.tools['jq'];
  /** The offer a person would be shown now. */
  const offered = async (project?: string) => await updates.offered('jq', project);
  /** Look, then approve what was shown. */
  const go = async (project?: string) =>
    await updates.update({
      tool: 'jq',
      ...(project === undefined ? {} : { project }),
      approve: await offered(project),
    });
  return { ...w, updates, prepared, states, versions, listed, locked, keptVersions, entry, offered, go };
}

/** An approval of a move to `rev`, as one was shown before the list said anything else. */
const to = (approval: ToolApproval, rev: string): ToolApproval => ({
  ...approval,
  to: { ...approval.to, ref: at(rev) },
});
const installed = `${ID_A}/jq/`;

describe('which tools can be updated', () => {
  test('one package of nixpkgs can, in either spelling; any other flake cannot', () => {
    expect(nixpkgsAttribute('nixpkgs#jq')).toBe('jq');
    expect(nixpkgsAttribute('github:NixOS/nixpkgs#gh')).toBe('gh');
    expect(nixpkgsAttribute('github:nixos/nixpkgs/nixos-unstable#python3Packages.requests')).toBe(
      'python3Packages.requests',
    );
    for (const other of [
      'github:kirin/aws-login',
      'github:NixOS/nixpkgs-evil#jq',
      'path:/x#jq',
      'nixpkgs',
      'nixpkgs#jq?x=1',
    ])
      expect(nixpkgsAttribute(other), other).toBeUndefined();
  });

  test('a pin builds the address from the package’s own attribute, and a package that is not one ignores it', () => {
    expect(pinnedFlake(jq, pin(REV, '1.8.0'))).toEqual({ ref: at(REV), lock: NEW_LOCK });
    expect(pinnedFlake(jq, undefined)).toEqual(jq.flake);
    expect(pinnedFlake(manifest(), pin(REV, '1.8.0'))).toEqual(manifest().flake);
    expect(projectFlakes(jq, undefined)).toEqual({ current: jq.flake });
    expect(projectFlakes(jq, { pin: pin(REV, '1.8.0'), previous: { version: '1.7.1' } })).toEqual({
      current: { ref: at(REV), lock: NEW_LOCK },
      before: jq.flake,
    });
  });
});

describe('a pin someone else writes waits for the owner', () => {
  const file = (entry: Record<string, unknown>): ProjectToolsFile => ({
    tools: { jq: { installs: {}, ...entry } },
  });

  test('a new or changed pin, and a new fallback, are each named', () => {
    expect(pinLoosens(undefined, file({ pin: pin(REV, '1.8.0') }))).toEqual([
      'jq would run a different program in this project (1.8.0)',
    ]);
    expect(pinLoosens(file({ pin: pin(REV, '1.8.0') }), file({ pin: pin(REV, '1.8.0', LOCK) }))).toHaveLength(1);
    expect(pinLoosens(file({}), file({ previous: { pin: pin(NEXT, '1.9.0') } }))).toEqual([
      'jq would be able to fall back to a different program (1.9.0)',
    ]);
  });

  test('the same pins, a dropped pin and a removed file loosen nothing', () => {
    const pinned = file({ pin: pin(REV, '1.8.0'), previous: { pin: pin(NEXT, '1.9.0') } });
    expect(pinLoosens(pinned, pinned)).toEqual([]);
    expect(pinLoosens(pinned, file({}))).toEqual([]);
    expect(pinLoosens(pinned, undefined)).toEqual([]);
  });
});

describe('what a project can update or undo', () => {
  test('the newer version of the pinned list is offered with its revision; a tool that is not from nixpkgs has no row', async () => {
    const w = await updateWorld();
    await w.service.add({ project: 'ferretry', as: 'personal', package: { manifest: manifest(), skill: skill() } });
    expect(await w.updates.rows('ferretry')).toEqual({
      rows: [
        {
          project: { id: ID_A, name: 'ferretry' },
          tool: 'jq',
          install: expect.stringContaining(installed),
          current: { ref: 'nixpkgs#jq', lock: LOCK, version: '1.7.1' },
          version: '1.7.1',
          next: { version: '1.8.0', rev: REV },
        },
      ],
    });
    expect((await w.updates.rows(undefined, 'aws')).rows).toEqual([]);
  });

  test('the same version offers nothing, and an unreadable list says why without losing what can be undone', async () => {
    const w = await updateWorld();
    w.listed.current = { pin: REV, entry: { attr: 'jq', version: '1.7.1' } };
    expect((await w.updates.rows()).rows[0]).not.toHaveProperty('next');
    w.listed.current = { pin: REV };
    expect((await w.updates.rows()).rows[0]).not.toHaveProperty('next');

    w.listed.current = { pin: REV, entry: { attr: 'jq', version: '1.8.0' } };
    await w.go('ferretry');
    w.listed.current = { unavailable: 'offline' };
    expect(await w.updates.rows()).toEqual({
      unavailable: 'offline',
      rows: [
        {
          project: { id: ID_A, name: 'ferretry' },
          tool: 'jq',
          install: expect.stringContaining(installed),
          current: { ref: at(REV), lock: NEW_LOCK, version: '1.8.0' },
          version: '1.8.0',
          undo: { version: '1.7.1' },
        },
      ],
    });
  });

  test('a pin that has not built says so: building, failed with nix’s sentence, or asked for when nothing has', async () => {
    const w = await updateWorld();
    await w.go();
    w.states.set(at(REV), { state: 'building' });
    expect((await w.updates.rows()).rows[0]?.build).toEqual({ state: 'building' });
    // What runs meanwhile is said only when it can: the version before, built.
    expect((await w.updates.rows()).rows[0]?.runs).toEqual({ version: '1.7.1' });
    w.states.set('nixpkgs#jq', { state: 'building' });
    expect((await w.updates.rows()).rows[0]).not.toHaveProperty('runs');
    w.states.delete('nixpkgs#jq');
    w.states.set(at(REV), { state: 'failed', sentence: 'its flake did not build' });
    expect((await w.updates.rows()).rows[0]?.build).toEqual({ state: 'failed', sentence: 'its flake did not build' });
    w.states.set(at(REV), { state: 'unknown' });
    w.prepared.length = 0;
    expect((await w.updates.rows()).rows[0]?.build).toEqual({ state: 'building' });
    expect(w.prepared).toEqual([at(REV)]);
  });

  test('a version nix cannot read is left out, and the newer one is still offered', async () => {
    const w = await updateWorld();
    w.versions.delete('nixpkgs#jq');
    const [row] = (await w.updates.rows()).rows;
    expect(row).not.toHaveProperty('version');
    expect(row?.next).toEqual({ version: '1.8.0', rev: REV });
    // A kept build names its own version, with Nix not asked.
    w.keptVersions.set('nixpkgs#jq', '1.7.1');
    expect((await w.updates.rows()).rows[0]?.version).toBe('1.7.1');
  });
});

describe('update, per project', () => {
  test('pins this project only, remembers the version before and starts building both', async () => {
    const w = await updateWorld();
    await w.service.add({ project: 'liftoff-infra', as: 'main', tool: 'jq' });
    w.prepared.length = 0;
    expect(await w.go('ferretry')).toEqual({
      project: { id: ID_A, name: 'ferretry' },
      tool: 'jq',
      version: '1.8.0',
      from: '1.7.1',
    });
    expect(w.entry()).toMatchObject({ pin: pin(REV, '1.8.0'), previous: { version: '1.7.1' }, default: 'main' });
    expect(w.entry(ID_B)).not.toHaveProperty('pin');
    expect(w.prepared).toEqual([at(REV), 'nixpkgs#jq']);
  });

  test('asking again for the pinned revision only starts its build again, even after the list moved on', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    await w.updates.update({ tool: 'jq', approve });
    const writes = w.installs.writes;
    w.listed.current = { pin: NEXT, entry: { attr: 'jq', version: '1.9.0' } };
    w.prepared.length = 0;
    expect(await w.updates.update({ tool: 'jq', approve })).toMatchObject({ version: '1.8.0', from: '1.7.1' });
    // "Try again" sends what the row already asks for, from and to alike.
    const [row] = (await w.updates.rows()).rows as [NonNullable<Awaited<ReturnType<typeof w.updates.rows>>['rows'][0]>];
    w.prepared.length = 0;
    expect(
      await w.updates.update({ tool: 'jq', approve: { install: row.install, from: row.current, to: row.current } }),
    ).toMatchObject({ version: '1.8.0' });
    expect(w.installs.writes).toBe(writes);
    expect(w.prepared).toEqual([at(REV)]);
  });

  test('an update on top of one that never built keeps the last version that ran to go back to', async () => {
    const w = await updateWorld();
    await w.go();
    w.states.set(at(REV), { state: 'failed', sentence: 'broken' });
    w.listed.current = { pin: NEXT, entry: { attr: 'jq', version: '1.9.0' } };
    expect(await w.go()).toMatchObject({ version: '1.9.0', from: '1.7.1' });
    expect(w.entry()?.previous).toEqual({ version: '1.7.1' });
  });

  test('an update on top of one that built goes back to that one', async () => {
    const w = await updateWorld();
    await w.go();
    w.listed.current = { pin: NEXT, entry: { attr: 'jq', version: '1.9.0' } };
    await w.go();
    expect(w.entry()?.previous).toEqual({ pin: pin(REV, '1.8.0'), version: '1.8.0' });
  });

  test('refuses a revision that is not the list’s, and changes nothing', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    await expect(w.updates.update({ tool: 'jq', approve: to(approve, NEXT) })).rejects.toThrow(
      'the Nix list has moved',
    );
    w.listed.current = { unavailable: 'offline' };
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow('offline');
    expect(w.entry()).not.toHaveProperty('pin');
  });

  test('a revision that cannot be fetched, or has no version, or is the version already run, changes nothing', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    w.locked.refused = 'Nix could not fetch that revision';
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow('could not fetch');
    await expect(w.offered()).rejects.toThrow('could not fetch');
    delete w.locked.refused;
    w.versions.delete(at(REV));
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow('no version of jq');
    w.versions.set(at(REV), '1.7.1');
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow('already at 1.7.1');
    expect(w.entry()).not.toHaveProperty('pin');
  });

  test('a change the writer holds is an answer, and a held file is not written over', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    w.installs.holdNext.add(ID_A);
    expect(await w.updates.update({ tool: 'jq', approve })).toMatchObject({ held: true });
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow('waits for the owner');
  });

  test('a tool removed while its revision was fetched is not written back', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    w.locked.meanwhile = () => void w.installs.files.delete(ID_A);
    await expect(w.updates.update({ tool: 'jq', project: 'ferretry', approve })).rejects.toThrow('not installed');
    expect(w.installs.files.has(ID_A)).toBe(false);
  });

  test('says which project: one that lacks the tool, none at all, or two', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    await expect(w.updates.update({ tool: 'jq', project: 'liftoff-infra', approve })).rejects.toThrow(
      'not installed in liftoff-infra',
    );
    await expect(w.updates.update({ tool: 'gh', approve })).rejects.toThrow('not installed in any project');
    await w.service.add({ project: 'liftoff-infra', as: 'main', tool: 'jq' });
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow('name one with --project');
  });

  test('a tool that is not from nixpkgs is refused by sentence, for a person and for an approved move', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    await w.service.add({ project: 'ferretry', as: 'personal', package: { manifest: manifest(), skill: skill() } });
    await expect(w.updates.update({ tool: 'aws', approve })).rejects.toThrow('cannot be updated here');
    await expect(w.updates.move(FERRETRY, 'aws', approve)).rejects.toThrow('cannot be updated here');
  });

  test('adding and removing another install keeps the project’s pin', async () => {
    const w = await updateWorld();
    await w.go();
    await w.service.add({ project: 'ferretry', as: 'second', tool: 'jq' });
    expect(w.entry()?.pin).toEqual(pin(REV, '1.8.0'));
    await w.service.remove('jq', 'main', 'ferretry');
    expect(w.entry()).toMatchObject({ pin: pin(REV, '1.8.0'), previous: { version: '1.7.1' }, default: 'second' });
  });
});

describe('an approval of what has since changed is refused', () => {
  test('the program it replaces, the install it was of, and the new program are each compared', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    const file = () => w.installs.files.get(ID_A) as ProjectToolsFile;
    const rewrite = (change: Record<string, unknown>) =>
      w.installs.files.set(ID_A, { tools: { ...file().tools, jq: { ...file().tools['jq']!, ...change } } });
    const original = structuredClone(file());

    // The project moved to another program since the look.
    rewrite({ pin: pin(NEXT, '1.9.0') });
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow(CHANGED_SINCE);

    // The tool was removed and added again: the same pin, another install.
    w.installs.files.set(ID_A, original);
    const main = original.tools['jq']!.installs['main']!;
    rewrite({ installs: { main: { ...main, addedAt: '2027-01-01T00:00:00.000Z' } } });
    await expect(w.updates.update({ tool: 'jq', approve })).rejects.toThrow(CHANGED_SINCE);

    // What would be run is not what was read.
    w.installs.files.set(ID_A, original);
    await expect(
      w.updates.update({ tool: 'jq', approve: { ...approve, to: { ...approve.to, lock: LOCK } } }),
    ).rejects.toThrow('the new program is another');
    await expect(
      w.updates.update({ tool: 'jq', approve: { ...approve, to: { ...approve.to, ref: 'github:else/where#jq' } } }),
    ).rejects.toThrow('not a newer version of this tool');
    expect(w.entry()).not.toHaveProperty('pin');
    expect(await w.updates.update({ tool: 'jq', approve })).toMatchObject({ version: '1.8.0' });
  });

  test('the offer names both programs whole, and its mark moves with any of the three', async () => {
    const w = await updateWorld();
    const approve = await w.offered();
    expect(approve).toEqual({
      install: expect.stringContaining(installed),
      from: { ref: 'nixpkgs#jq', lock: LOCK, version: '1.7.1' },
      to: { ref: at(REV), lock: NEW_LOCK, version: '1.8.0' },
    });
    const mark = approvalMark(approve);
    expect(mark).toMatch(/^[0-9a-f]{16}$/u);
    for (const other of [
      { ...approve, install: 'x' },
      { ...approve, from: { ...approve.from, lock: NEW_LOCK } },
      { ...approve, to: { ...approve.to, ref: at(NEXT) } },
    ])
      expect(approvalMark(other)).not.toBe(mark);
  });
});

describe('undo goes back to exactly what ran before', () => {
  test('to the package’s own flake, leaving no pin behind', async () => {
    const w = await updateWorld();
    await w.go();
    w.states.set(at(REV), { state: 'failed', sentence: 'broken' });
    expect(await w.updates.undo({ tool: 'jq' })).toEqual({
      project: { id: ID_A, name: 'ferretry' },
      tool: 'jq',
      version: '1.7.1',
      from: '1.8.0',
    });
    expect(w.entry()).not.toHaveProperty('pin');
    expect(w.entry()).not.toHaveProperty('previous');
    await expect(w.updates.undo({ tool: 'jq' })).rejects.toThrow('no update to undo');
  });

  test('to the pin before, byte for byte', async () => {
    const w = await updateWorld();
    await w.go();
    w.listed.current = { pin: NEXT, entry: { attr: 'jq', version: '1.9.0' } };
    await w.go();
    w.prepared.length = 0;
    expect(await w.updates.undo({ tool: 'jq', project: 'ferretry' })).toMatchObject({
      version: '1.8.0',
      from: '1.9.0',
    });
    expect(w.entry()?.pin).toEqual(pin(REV, '1.8.0'));
    expect(w.prepared).toEqual([at(REV)]);
  });

  test('a held undo is an answer', async () => {
    const w = await updateWorld();
    await w.go();
    w.installs.holdNext.add(ID_A);
    expect(await w.updates.undo({ tool: 'jq' })).toMatchObject({ held: true });
  });
});

describe('a ferret asks for the newer version', () => {
  async function askWorld(installed = true) {
    const w = await updateWorld();
    if (!installed) w.installs.files.clear();
    const raised: NeedRequest[] = [];
    const need = new ToolNeedService({
      projects: async () => PROJECTS,
      projectOf: ownerByPath(PROJECTS),
      packages: w.packages,
      installs: w.installs,
      workFolder: async () => '/work/ferretry',
      ownerReach: async () => ({ allowed: true }),
      asks: {
        raise: async request => {
          raised.push(request);
          return { ask: 'A7', repeat: false };
        },
      },
      offer: async (project, tool) => await w.updates.offer(project, tool),
    });
    return { ...w, raised, need };
  }

  test('raises one ask naming both versions and the revision', async () => {
    const w = await askWorld();
    expect(await w.need.need('mira', { tool: 'jq', why: 'a fix I need', update: true })).toEqual({
      ask: 'A7',
      repeat: false,
    });
    expect(w.raised[0]?.update).toEqual({ rev: REV, approval: await w.offered() });
    expect(w.raised[0]?.about).toEqual(
      expect.arrayContaining([
        '**jq: 1.7.1 → 1.8.0**',
        'Now:',
        '- address `nixpkgs#jq`',
        `- hash \`${LOCK}\``,
        'New:',
        `- revision \`${REV}\``,
        `- hash \`${NEW_LOCK}\``,
      ]),
    );
    expect(w.entry()).not.toHaveProperty('pin');
  });

  test('refuses when the tool is not installed, or there is nothing newer', async () => {
    const w = await askWorld();
    w.listed.current = { pin: REV, entry: { attr: 'jq', version: '1.7.1' } };
    expect(await w.need.need('mira', { tool: 'jq', why: 'x', update: true })).toEqual({
      refused: 'jq is already at 1.7.1, the newest the Nix list holds',
    });
    w.listed.current = { pin: REV };
    expect(await w.need.need('mira', { tool: 'jq', why: 'x', update: true })).toMatchObject({
      refused: 'the Nix list names no version of jq',
    });
    w.listed.current = { unavailable: 'offline' };
    expect(await w.need.need('mira', { tool: 'jq', why: 'x', update: true })).toEqual({ refused: 'offline' });
    w.listed.current = { pin: REV, entry: { attr: 'jq', version: '1.8.0' } };
    w.locked.refused = 'no network';
    expect(await w.need.need('mira', { tool: 'jq', why: 'x', update: true })).toEqual({ refused: 'no network' });
    const bare = await askWorld(false);
    expect(await bare.need.need('mira', { tool: 'jq', why: 'x', update: true })).toMatchObject({
      refused: expect.stringContaining('without --update'),
    });
    expect(await bare.updates.offer(ID_A, 'jq')).toMatchObject({
      refused: expect.stringContaining('cannot be updated'),
    });
    expect(w.raised).toEqual([]);
  });

  test('the ask’s key names the revision, and no other key passes for one', () => {
    const update = needKey(ID_A, 'jq', 2, REV);
    expect(parseNeedKey(update)).toEqual({ project: ID_A, tool: 'jq', rev: REV });
    expect(parseNeedKey(needKey(ID_A, 'jq', 2))).toEqual({ project: ID_A, tool: 'jq' });
    for (const bad of [
      update.replace('tools.update', 'tools.need'),
      needKey(ID_A, 'jq', 2).replace('tools.need', 'tools.update'),
      update.replace(REV, 'abc'),
    ])
      expect(parseNeedKey(bad), bad).toBeUndefined();
  });

  const answer = (effect: string): ApplyingAnswer =>
    ({ by: 'host', raiseKey: needKey(ID_A, 'jq', 1, REV), answer: { effect } }) as unknown as ApplyingAnswer;

  test('Approve moves the project to the revision asked, through the same update; Reject changes nothing', async () => {
    const w = await updateWorld();
    let recorded: ToolApproval | undefined = await w.offered();
    const apply = new NeedApply({
      packages: w.packages,
      installs: w.installs,
      add: async () => {
        throw new Error('not an add');
      },
      asked: async () => recorded,
      update: async (_project, tool, approval) => await w.updates.move(FERRETRY, tool, approval),
    });
    expect(await apply.apply(answer('reject'))).toBe('applied');
    expect(w.entry()).not.toHaveProperty('pin');
    w.listed.current = { pin: NEXT, entry: { attr: 'jq', version: '1.9.0' } };
    expect(await apply.apply(answer('approve'))).toBe('applied');
    expect(w.entry()?.pin?.rev).toBe(REV);
    // Asked against what the project ran before that: stale now, so the ask stays open and says what to do.
    w.listed.current = { pin: NEXT, entry: { attr: 'jq', version: '1.9.0' } };
    const stale = { refused: `${CHANGED_SINCE}. Choose Reject; the ferret can ask again.` };
    recorded = to(recorded as ToolApproval, NEXT);
    expect(await apply.apply({ ...answer('approve'), raiseKey: needKey(ID_A, 'jq', 2, NEXT) })).toEqual(stale);
    recorded = undefined;
    expect(await apply.apply(answer('approve'))).toEqual(stale);
    w.installs.files.clear();
    expect(await apply.apply(answer('approve'))).toEqual({
      refused: 'jq is no longer installed in that project, so nothing can be updated',
    });
  });

  test('a waiting request for a newer version says so', async () => {
    const rows = await openNeeds({
      projects: async () => PROJECTS,
      asks: { open: async () => [{ ask: 'A1', project: ID_A, tool: 'jq', at: 'now', update: true }] },
    });
    expect(rows[0]).toMatchObject({ update: true, project: { name: 'ferretry' } });
  });
});

describe('the version before keeps running until the new one has built', () => {
  async function runWorld(located: Record<string, ProgramLocated>) {
    const w = await updateWorld();
    await w.go();
    const logs: string[] = [];
    const spawned: string[] = [];
    const run = async () =>
      await runToolCommand(
        {
          clock: fixedClock(),
          packages: w.packages,
          installs: w.installs,
          programs: {
            prepare: () => undefined,
            state: () => ({ state: 'ready' }),
            locate: (flake: ToolFlake) => located[flake.ref] ?? { ok: false, state: 'building' },
            forget: () => undefined,
          },
          environment: async () => ({ ok: true, env: {} as never }),
          spawn: {
            run: async program => {
              spawned.push(program);
              return { exitCode: 0, signal: null, stdout: '', stderr: '' } as never;
            },
          },
          permit: () => () => undefined,
          mask: async text => text,
          log: line => void logs.push(line),
        },
        { project: ID_A, tool: 'jq', argv: ['jq', '.'] },
      );
    return { run, logs, spawned };
  }

  test('a failed or unfinished build runs the version before and says so in the log', async () => {
    const w = await runWorld({
      [at(REV)]: { ok: false, state: 'failed', sentence: 'broken' },
      'nixpkgs#jq': { ok: true, path: '/nix/store/old/bin/jq' },
    });
    expect(await w.run()).toMatchObject({ ran: true });
    expect(w.spawned).toEqual(['/nix/store/old/bin/jq']);
    expect(w.logs[0]).toContain('still runs the version before its update');
  });

  test('once built the new one runs; with neither built it says the new one is building', async () => {
    const built = await runWorld({ [at(REV)]: { ok: true, path: '/nix/store/new/bin/jq' } });
    await built.run();
    expect(built.spawned).toEqual(['/nix/store/new/bin/jq']);
    const none = await runWorld({});
    expect(await none.run()).toMatchObject({ ran: false, refused: expect.stringContaining('still building') });
  });
});

describe('build ahead and the pinned list', () => {
  test('a pinned project builds its own flake and the one before it', async () => {
    const w = await updateWorld();
    await w.go();
    const prepared: string[] = [];
    const swept: (readonly string[])[] = [];
    const ahead = async () =>
      await buildAhead({
        installs: w.installs,
        packages: w.packages,
        programs: { prepare: flake => void prepared.push(flake.ref) },
        sweep: async wanted => void swept.push(wanted.map(flake => flake.ref)),
        warn: () => undefined,
      });
    await ahead();
    expect(prepared).toEqual([at(REV), 'nixpkgs#jq']);
    // Exactly those are kept; anything else a project no longer asks for is let go.
    expect(swept).toEqual([[at(REV), 'nixpkgs#jq']]);
    // A package that cannot be read says nothing about its programs, so then nothing is let go.
    w.packages.stored.clear();
    await ahead();
    expect(swept).toHaveLength(1);
  });

  test('one attribute is read from the pinned list by its exact name', async () => {
    const search = (list: () => Promise<unknown>) =>
      new PackageSearch({
        source: { pin: async () => REV, list },
        store: { read: async () => undefined, write: async () => undefined, held: async () => undefined },
        clock: { nowMs: () => 0 },
        pinTtlMs: 1000,
      });
    const found = search(async () => ({ packages: { jq: { version: '1.8.0' }, jqp: { version: '2' } } }));
    expect(await found.entry('jq')).toEqual({ pin: REV, entry: { attr: 'jq', version: '1.8.0' } });
    expect(await found.entry('j')).toEqual({ pin: REV });
    const offline = search(async () => {
      throw new Error('offline');
    });
    expect(await offline.entry('jq')).toMatchObject({ unavailable: expect.any(String) });
  });
});
