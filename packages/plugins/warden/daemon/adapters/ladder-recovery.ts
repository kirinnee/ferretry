/** Read Mailbox's own receipt and use only Ferrets' conditional restart door. */
import type { FerretId, FerretsApi, ResumeOptions, RunnerHandle, StartFailure } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { Result } from '@ferretry/std';
import { nudgeStatusOf } from '../lib/fix-ladder-nudge.ts';
import type { WardenRemedyPort } from '../lib/remedy.ts';

// Additive core door: hosts predating it skip the rung. This matches the core contract without requiring a base merge.
interface ConditionalRestart {
  restartOnly?(
    ferret: FerretId,
    message: string | undefined,
    options: Omit<ResumeOptions, 'replaceLiveTerminal' | 'queued'> & {
      readonly launch: string;
      readonly confirm: () => Promise<boolean>;
    },
  ): Promise<
    Result<
      { readonly ferret: FerretId; readonly launch: RunnerHandle },
      | StartFailure
      | {
          readonly code: 'restart_launch_moved' | 'restart_declined' | 'stopped_not_restarted' | 'restart_uncertain';
          readonly reason: string;
        }
    >
  >;
}
export function ladderRecovery(
  ferrets: FerretsApi,
  conversation: ConversationApi,
  authorize: (id: string) => Promise<void>,
  nowMs: () => number,
): Pick<WardenRemedyPort, 'nudgeStatus' | 'handle' | 'restartIf'> {
  const door = (ferrets as FerretsApi & ConditionalRestart).restartOnly;
  return {
    handle: async id => await ferrets.handle(id as FerretId),
    nudgeStatus: async (id, sendId) =>
      nudgeStatusOf(await conversation.sendRecord(id as FerretId, sendId).catch(() => undefined), nowMs()),
    ...(door === undefined
      ? {}
      : {
          restartIf: async (id, message, origin, launch, confirm) => {
            try {
              await authorize(id);
            } catch {
              return { kind: 'refused' as const, reason: 'the automatic restart policy refused it' };
            }
            let carried = false;
            try {
              const result = await door.call(ferrets, id as FerretId, message, {
                origin,
                launch,
                confirm,
                automatic: true,
                actor: 'warden',
                onCarried: () => {
                  carried = true;
                },
              });
              if (result.ok) return { kind: 'restarted' as const, launch: result.value.launch, carried };
              const error = result.error;
              return {
                kind:
                  error.code === 'restart_uncertain'
                    ? ('unknown' as const)
                    : error.code === 'stopped_not_restarted'
                      ? ('stopped' as const)
                      : ('refused' as const),
                reason: error.reason,
              };
            } catch {
              return { kind: 'unknown' as const, reason: 'the guarded restart did not return a result' };
            }
          },
        }),
  };
}
