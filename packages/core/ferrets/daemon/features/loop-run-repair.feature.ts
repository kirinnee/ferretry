/** A stray damaged stamp has no task to bind. Only this paired-person act ends exactly the revision they saw. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ApiError, jsonResponse, type CallContext } from '@ferretry/kernel/contract';
import { callerIsAgent, CAPABILITIES, claimEveryCallerProof, STEP_UP_ACTS } from '@ferretry/core-gate/contract';
import { milliseconds } from '@ferretry/std';
import { FerretLoopRunFiles, LoopStart, type FerretId } from '../../contract/index.ts';
import { parseBody } from '../lib/http/body.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

const Request = z.strictObject({ revision: z.string().min(1).max(1024) });
export const damagedStampSubject = (ferret: string, revision: string): string =>
  `damaged:${createHash('sha256').update(JSON.stringify({ ferret, revision })).digest('hex')}`;

const paired = (call: CallContext): void => {
  if (
    call.credential?.tokenClass !== 'device' ||
    call.governance?.governed !== true ||
    callerIsAgent(call.credential, call.actor) ||
    !call.governance.decide({ capability: CAPABILITIES.fleet, axis: 'configure' }).allowed
  )
    throw new ApiError(403, 'Take this ferret out of the run from the app on a paired device.', 'forbidden');
};

async function notMember(f: FerretsContext, id: FerretId): Promise<void> {
  const controller = new AbortController();
  const late = Promise.withResolvers<'unknown'>();
  const cancel = f.kernel.clock.after(milliseconds(5000), () => {
    controller.abort();
    late.resolve('unknown');
  });
  try {
    const source = f.hooks.providers(LoopStart).get('loops');
    const answer = await Promise.race([
      source?.membership?.(id, controller.signal).catch(() => 'unknown') ?? Promise.resolve('unknown'),
      late.promise,
    ]);
    if (answer === 'known')
      throw new ApiError(
        409,
        'This ferret has a member row. Take it out through its task’s money choice, with the spec version and amount.',
        'known-member',
      );
    if (answer !== 'none')
      throw new ApiError(
        503,
        'Loops could not confirm that this stray stamp has no member row. Try again when Loops is available, or restore loop-run.json from a backup.',
        'unavailable',
      );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      'Loops could not check this stray stamp. Try again when Loops is available, or restore loop-run.json from a backup.',
      'unavailable',
    );
  } finally {
    cancel();
    controller.abort();
  }
}

async function revision(f: FerretsContext, id: FerretId): Promise<string> {
  if (!(await f.service.core.ports.loopStamp?.read(id))?.unreadable)
    throw new ApiError(409, 'This run stamp is readable. Use the task’s money choice.', 'not-damaged');
  const stamp = await f.kernel.state.version(FerretLoopRunFiles, id);
  if (stamp === undefined) throw new ApiError(409, 'The run stamp changed. Read it again.', 'version-conflict');
  return stamp.etag;
}

function register(f: FerretsContext): FeatureContribution {
  return {
    routes: {
      'GET /v1/ferrets/:ferretId/loop-run/repair': async call => {
        paired(call);
        const id = await f.pathFerret(call);
        await notMember(f, id);
        return jsonResponse({
          ferret: id,
          revision: await revision(f, id),
          sentence:
            'This damaged stamp names no known run. Confirm with your passkey to take this ferret out and write ended.',
        });
      },
      'POST /v1/ferrets/:ferretId/loop-run/repair': async call => {
        paired(call);
        const id = await f.pathFerret(call);
        const request = await parseBody(call.request, Request);
        await f.service.exclusive(id, async () => {
          await notMember(f, id);
          if ((await revision(f, id)) !== request.revision)
            throw new ApiError(409, 'The run stamp changed. Read it again.', 'version-conflict');
          const subject = damagedStampSubject(id, request.revision);
          if (!claimEveryCallerProof(call, STEP_UP_ACTS.detachLoopFerret, subject))
            throw new ApiError(
              403,
              'Confirm taking this ferret out with your passkey.',
              'grant_step_up_required',
              undefined,
              {
                demand: {
                  capability: 'fleet',
                  axis: 'configure',
                  act: 'detach-loop-ferret',
                  subject,
                  summary: `End the damaged run stamp of ${id}.`,
                },
              },
            );
          // One lifecycle queue, last revision check immediately before the owner-confirmed remove + whole write.
          if ((await revision(f, id)) !== request.revision)
            throw new ApiError(409, 'The run stamp changed. Nothing was written.', 'version-conflict');
          await f.service.core.ports.loopStamp?.write(id, undefined);
        });
        await f.service.get(id); // Refresh only the runtime decoration, never ferret.json.
        return jsonResponse({ ended: true });
      },
    },
  };
}

export default { id: 'loop-run-repair', register } satisfies FerretsFeature;
