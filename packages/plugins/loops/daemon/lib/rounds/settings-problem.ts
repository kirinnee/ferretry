import type { ConfigPort } from '@ferretry/kernel/contract';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG } from '../../../contract/config.ts';

/** Whether this named settings file (as {@link settingsProblemOf} names it) still cannot be read and has no last good version. */
export function settingsFileBroken(config: Pick<ConfigPort, 'fileState'>, file: string): boolean {
  if (file === 'loops.yaml') return settingsProblemOf(config) !== undefined;
  const project = /^loop-projects\/(.+)\.yaml$/u.exec(file)?.[1];
  return project !== undefined && settingsProblemOf(config, project) === file;
}

/**
 * The name of the settings file the loop limits cannot be read from, or `undefined`. ONLY a file that is there but does not check AND has no
 * earlier good version counts: no file at all means the usual amounts, and a broken file with a last good version keeps that version
 * (the kernel's own rule), so neither is a problem. The machine's file comes first, then the project's.
 */
export function settingsProblemOf(config: Pick<ConfigPort, 'fileState'>, project?: string): string | undefined {
  const lost = (def: Parameters<ConfigPort['fileState']>[0], name?: string): boolean => {
    const state = config.fileState(def, name);
    return state.state === 'invalid' && !state.inEffect;
  };
  if (lost(LOOP_CEILING_CONFIG)) return 'loops.yaml';
  if (project !== undefined && lost(LOOP_PROJECTS_CONFIG, project)) return `loop-projects/${project}.yaml`;
  return undefined;
}
