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
const loose: FerretRecord = { ...record('loose'), projectId: 'unfiled' };

test('Ferrets takes secrets.ferret-projects under its own key only', () => {
  const keys = manifest.hooks.takes.filter(take => take.hook.name === SecretScopes.name).map(take => take.key);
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
