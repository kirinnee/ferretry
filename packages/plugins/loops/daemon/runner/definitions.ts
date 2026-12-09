/**
 * THE LOOP AS IT IS NOW: its file in effect and the limits it runs under (loop ∩ project ∩ machine, PLAN §14b), read from the
 * config collections when asked, never cached, so an edit that tightens a limit applies to the next admit at once.
 */
import type { ConfigPort } from '@ferretry/kernel/contract';
import {
  DEFAULT_MACHINE_LOOP_CEILING,
  DEFAULT_PROJECT_LOOP_SETTINGS,
  effectiveLimits,
  LOOP_CEILING_CONFIG,
  LOOP_PROJECTS_CONFIG,
  type LoopFile,
  LOOPS_CONFIG,
} from '../../contract/index.ts';
import type { RunnerRepo } from './repo.ts';
import type { Definition } from './starter.ts';

export class Definitions {
  constructor(
    private readonly repo: Pick<RunnerRepo, 'loopById'>,
    private readonly config: Pick<ConfigPort, 'collection' | 'file'>,
  ) {}

  files(): Pick<ReadonlyMap<string, LoopFile | undefined>, 'get'> {
    return this.config.collection(LOOPS_CONFIG);
  }

  limitsOf(file: LoopFile): Definition['limits'] {
    return effectiveLimits(
      file,
      this.config.collection(LOOP_PROJECTS_CONFIG).get(file.project) ?? DEFAULT_PROJECT_LOOP_SETTINGS,
      this.config.file(LOOP_CEILING_CONFIG) ?? DEFAULT_MACHINE_LOOP_CEILING,
    );
  }

  /** The definition of loop `L12`, or `undefined` when it has no file in effect. */
  async of(loopId: string): Promise<Definition | undefined> {
    const record = await this.repo.loopById(loopId);
    const file = record === undefined ? undefined : this.files().get(record.slug);
    return file === undefined ? undefined : { file, limits: this.limitsOf(file) };
  }
}
