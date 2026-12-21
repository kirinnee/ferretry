/**
 * Board reads the ONE ownership rule: every row of the shared decision table, in both list orders. A ferret with no parent files
 * under the table's owner (Unfiled when there is none); a parent's board is inherited only when the table names the parent's project
 * (or ties it), or, when nobody names the folder's repository, when the folder is inside the parent's project.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { projectHoldingFolder } from '@ferretry/plugin-projects/contract';
import { OWNERSHIP_TABLE, TABLE_HOME } from '@ferretry/plugin-projects/contract/testing';
import { type BoardProjectId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import { resolveFerretProject } from '../../../daemon/lib/projects/index.ts';

const NAMED = new Set(['attached', 'root', 'main-checkout', 'listed', 'home-main-checkout', 'home-listed']);

describe('the board a ferret works on is the ownership table’s owner, on every row and in both list orders', () => {
  for (const row of OWNERSHIP_TABLE)
    it(`line ${row.line}: ${row.name}`, () => {
      for (const projects of [row.projects, row.projects.toReversed()]) {
        const resolve = (parentProjectId?: string) =>
          resolveFerretProject({
            folder: row.folder,
            projects,
            commonDirectory: row.commonDirectory ?? null,
            scratchRoots: [],
            home: TABLE_HOME,
            ...(parentProjectId === undefined ? {} : { parentProjectId: parentProjectId as BoardProjectId }),
          }).projectId;
        const owner = (row.owner ?? UNFILED_PROJECT_ID) as BoardProjectId;
        should(resolve()).equal(owner);
        for (const parent of projects) {
          const inherits = NAMED.has(row.via)
            ? (row.claimants ?? [row.owner]).includes(parent.id)
            : projectHoldingFolder([parent], row.folder) !== undefined;
          should(resolve(parent.id)).equal(inherits ? parent.id : owner);
        }
      }
    });
});
