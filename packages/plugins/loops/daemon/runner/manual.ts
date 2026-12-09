/**
 * RUN NOW (`fy loop run ~L12`, the app's button): the manual trigger. A person asks for ONE run of a loop that is on; it is
 * queued like any other and the runner is woken, so it starts as soon as the limits allow (never past them). The trigger key is
 * the request's own id, so a retry of the same request is the SAME run and a new click is a new one. The route is the owner's
 * alone (`caller: 'person'`): a ferret starts nothing through here.
 */
import { ApiError } from '@ferretry/kernel/contract';
import { type LoopRunNowAnswer, LoopIdSchema, RunIdSchema } from '../../contract/index.ts';
import type { Definitions } from './definitions.ts';
import { manualKey } from './keys.ts';
import type { RunnerRepo } from './repo.ts';

export class ManualTrigger {
  constructor(
    private readonly repo: RunnerRepo,
    private readonly definitions: Definitions,
    /** Wakes the runner: the run is started in this beat, not the next. */
    private readonly kick: () => void,
  ) {}

  async run(loopRef: string, requestId: string): Promise<LoopRunNowAnswer> {
    const parsed = LoopIdSchema.safeParse(loopRef.startsWith('~') ? loopRef.slice(1) : loopRef);
    const record = parsed.success ? await this.repo.loopById(parsed.data) : undefined;
    if (record === undefined) throw new ApiError(404, `no loop ${loopRef}`, 'not-found');
    if (record.state !== 'on')
      throw new ApiError(409, `${record.id} is ${record.state}: only a loop that is on can run`, 'conflict');
    const definition = await this.definitions.of(record.id);
    if (definition === undefined)
      throw new ApiError(409, `${record.id} has no file in effect yet: it waits for the owner`, 'conflict');
    const spec = { loopId: record.id, project: definition.file.project, triggerKey: manualKey(requestId), round: 1 };
    await this.repo.enqueue(spec);
    this.kick();
    return { id: record.id, runId: RunIdSchema.parse(await this.repo.runIdOf(spec)) };
  }
}
