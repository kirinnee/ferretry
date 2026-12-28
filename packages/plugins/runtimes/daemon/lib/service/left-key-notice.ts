/**
 * ONE NOTICE FOR THE OWNER when a profile's gateway key does not count beside its login: a person who used that gateway in a terminal would
 * else meet the tool's own "not signed in". It names the profiles and says what keeps the gateway working (`contract/left-key.ts`). It is
 * raised after a start and kept under one request id for life, so a restart never says it again; what comes later is said on the
 * runtime's page and at its start.
 */
import { AskConflictError, type AsksApiV2, NOTICE_BUZZ_URGENCY, RaiseKeySchema } from '@ferretry/core-asks/contract/v2';
import { leavesKey, leftKeySentence } from '../../../contract/left-key.ts';
import type { RuntimeView } from '../../../contract/index.ts';

const NOTICE = 'runtimes.left-key';

export async function noticeLeftKeys(
  asks: Pick<AsksApiV2, 'raise'> | undefined,
  runtimes: readonly Pick<RuntimeView, 'profile' | 'beside'>[],
): Promise<void> {
  const leftOut = new Map(
    runtimes.flatMap(({ profile, beside }) =>
      beside !== undefined && leavesKey(beside.leftOut) ? [[profile, beside.leftOut] as const] : [],
    ),
  );
  if (asks === undefined || leftOut.size === 0) return;
  const profiles = [...leftOut.keys()].toSorted();
  const named = profiles.map(profile => `"${profile}"`).join(', ');
  try {
    await asks.raise(
      {
        kind: 'notice',
        title:
          `The gateway of ${profiles.length === 1 ? 'the profile' : 'these profiles'} ${named} is not used any more`.slice(
            0,
            240,
          ),
        why: profiles
          .map(profile => leftKeySentence(profile, leftOut.get(profile) ?? []))
          .join('\n')
          .slice(0, 2_048),
        urgency: NOTICE_BUZZ_URGENCY,
        about: { kind: 'machine' },
        raisedBy: 'daemon',
      },
      { requestId: NOTICE, raiseKey: RaiseKeySchema.parse(NOTICE) },
    );
  } catch (error) {
    // It was said once with other profiles: it stands.
    if (!(error instanceof AskConflictError)) throw error;
  }
}
