import { expect, test } from 'bun:test';
import { SecretScopes } from '@ferretry/core-vault/contract';
import type { FerretRecord } from '../../../../contract/index.ts';
import { ferretProjects } from '../../../../daemon/modules/ferret-projects.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import manifest from '../../../../manifest.ts';
import { record } from './route-fixture.ts';

/** The Vault asks which project a ferret was started in; Ferrets answers from the record stamped at its start. */

const SHOP = '11111111-1111-4111-8111-111111111111';
const lead: FerretRecord = { ...record('lead'), projectId: SHOP };
const helper: FerretRecord = { ...record('helper', 'lead'), projectId: SHOP };
const OTHER = '22222222-2222-4222-8222-222222222222';
const loose: FerretRecord = { ...record('loose'), projectId: 'unfiled' };

test('Ferrets takes secrets.ferret-projects under its own key only', () => {
  const keys = manifest.hooks.takes.flatMap(take =>
    take.hook.name === SecretScopes.name && 'key' in take ? [take.key] : [],
  );
  expect(keys).toEqual(['ferrets']);
  expect(SecretScopes.takers).toContain('ferrets');
});

test('the project is the one stamped on the record: a lead, its helper, an unfiled ferret, a stranger', async () => {
  const projects = ferretProjects(new FerretRegistry([lead, helper, loose, record('bare')]));
  expect(await projects.projectOf('lead')).toBe(SHOP);
  // A helper's record carries the lead's project from its start; nothing is worked out again.
  expect(await projects.projectOf('helper')).toBe(SHOP);
  // The Vault treats `unfiled` as no project; a record with none, and a ferret not held, answer nothing.
  expect(await projects.projectOf('loose')).toBe('unfiled');
  expect(await projects.projectOf('bare')).toBeUndefined();
  expect(await projects.projectOf('ghost')).toBeUndefined();
});

test('a later launch or move rewrites the record around the project, never the project', async () => {
  const registry = new FerretRegistry([lead]);
  // The record is saved again as the ferret stops and restarts; the project fact is read from it, never recomputed.
  registry.put({ ...lead, state: 'stopped' });
  registry.put({ ...lead, state: 'working' } as FerretRecord);
  expect(await ferretProjects(registry).projectOf('lead')).toBe(SHOP);
});

test('a helper whose folder put it in ANOTHER project answers nothing, from a project lead or an unfiled one', async () => {
  // The Board stamps a helper from its own folder when that is outside the lead's repo: here project B's checkout.
  const strayed: FerretRecord = { ...record('strayed', 'lead', '/work/other'), projectId: OTHER };
  const fromLoose: FerretRecord = { ...record('fromLoose', 'loose', '/work/other'), projectId: OTHER };
  const projects = ferretProjects(new FerretRegistry([lead, loose, strayed, fromLoose]));
  expect(await projects.projectOf('strayed')).toBeUndefined();
  expect(await projects.projectOf('fromLoose')).toBeUndefined();
  // The lead itself is unchanged, and an unfiled lead still answers its own word (the Vault treats it as no project).
  expect(await projects.projectOf('lead')).toBe(SHOP);
  expect(await projects.projectOf('loose')).toBe('unfiled');
});

test('a helper with no stamp under a project lead answers nothing; a grandchild answers the ROOT lead', async () => {
  const unstamped = record('unstamped', 'lead');
  const child: FerretRecord = { ...record('child', 'helper'), projectId: SHOP };
  const strayedChild: FerretRecord = { ...record('strayedChild', 'helper'), projectId: OTHER };
  const projects = ferretProjects(new FerretRegistry([lead, helper, unstamped, child, strayedChild]));
  expect(await projects.projectOf('unstamped')).toBeUndefined();
  expect(await projects.projectOf('child')).toBe(SHOP);
  expect(await projects.projectOf('strayedChild')).toBeUndefined();
});

test('a chain that cannot be read answers nothing: an archived lead, a missing middle, a loop', async () => {
  // Only the helper is in memory; its lead has been archived out of the registry.
  expect(await ferretProjects(new FerretRegistry([helper])).projectOf('helper')).toBeUndefined();
  const child: FerretRecord = { ...record('child', 'helper'), projectId: SHOP };
  expect(await ferretProjects(new FerretRegistry([lead, child])).projectOf('child')).toBeUndefined();
  const a: FerretRecord = { ...record('a', 'b'), projectId: SHOP };
  const b: FerretRecord = { ...record('b', 'a'), projectId: SHOP };
  expect(await ferretProjects(new FerretRegistry([a, b])).projectOf('a')).toBeUndefined();
});
