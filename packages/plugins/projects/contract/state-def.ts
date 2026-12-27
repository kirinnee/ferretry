import { defineState } from '@ferretry/kernel/contract';
import { PROJECTS_FORMAT, ProjectsFileSchema } from './wire.ts';
import { widenedLimits } from './projects.upgrade.ts';

/**
 * `state/projects/projects.json`: the registry, `format: 2` (§9.2; format 1 was 50 repositories a project, the step hands its body on). The manifest declares the same file (the
 * kernel matches a declaration by name, path, store and format); the daemon half reads and writes through this one.
 * Damaged = the subsystem fails closed.
 */
export const PROJECTS_STATE = defineState({
  name: 'projects',
  path: 'projects.json',
  store: 'json',
  format: PROJECTS_FORMAT,
  upgrade: { from: 1, run: widenedLimits },
  schema: ProjectsFileSchema,
});
