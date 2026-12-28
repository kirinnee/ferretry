/**
 * ONE NOTICE FOR THE OWNER when an address or a key of a profile does not count beside its login: a gateway that worked until an update would
 * else stop without a word. It names the profiles and says what keeps the gateway working (`contract/left-key.ts`). It is raised after a
 * start and kept under one request id for life, so a restart never says it again; what comes later is said on the runtime's page and at
 * its start. It goes by itself when no runtime leaves anything out any more.
 */
import {
  AskConflictError,
  type AsksApiV2,
  closeRequest,
  NOTICE_BUZZ_URGENCY,
  RaiseKeySchema,
} from '@ferretry/core-asks/contract/v2';
import { leavesGateway, notUsedSentence } from '../../../contract/left-key.ts';
import type { RuntimeView } from '../../../contract/index.ts';

const NOTICE = 'runtimes.left-key';

/** The longest a notice may say; the rest is on each runtime's page. */
const LONGEST = 2_048;
const MORE = 'There are more: the page of each runtime says it.';

/** Whole sentences only, as many as fit. */
function fitting(sentences: readonly string[]): string {
  if (sentences.join('\n').length <= LONGEST) return sentences.join('\n');
  const fits: string[] = [];
  for (const sentence of sentences) {
    if ([...fits, sentence, MORE].join('\n').length > LONGEST) break;
    fits.push(sentence);
  }
  return [...fits, MORE].join('\n');
}

type OnLogin = Pick<RuntimeView, 'profile' | 'beside'> & { readonly credential: { readonly id: string } };

const rowsOf = (runtimes: readonly OnLogin[]) =>
  runtimes.flatMap(({ profile, credential, beside }) => {
    const sentence = notUsedSentence({ profile, login: credential.id, beside });
    return sentence === undefined ? [] : [{ profile, sentence, gateway: leavesGateway(beside?.leftOut ?? []) }];
  });

/** After a publish: the notice goes when nothing is left out any more. Never raises one: who changes a profile now reads it on the page. */
export async function endNoticeWhenSettled(
  asks: Pick<AsksApiV2, 'find' | 'show' | 'close'> | undefined,
  runtimes: readonly OnLogin[],
): Promise<void> {
  // A login nobody can read for a moment leaves nothing out just then: that settles nothing.
  if (asks === undefined || rowsOf(runtimes).length > 0 || runtimes.some(({ beside }) => beside?.place === 'unclear'))
    return;
  await closeRequest(asks, NOTICE, { reason: 'withdrawn' }, `${NOTICE}.close`);
}

/** After a start: the one notice, or its end. */
export async function noticeLeftOut(
  asks: Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'> | undefined,
  runtimes: readonly OnLogin[],
): Promise<void> {
  const rows = rowsOf(runtimes);
  if (asks === undefined) return;
  if (rows.length === 0) return await endNoticeWhenSettled(asks, runtimes);
  const profiles = [...new Set(rows.map(({ profile }) => profile))].toSorted();
  const named = `${profiles.length === 1 ? 'the profile' : 'these profiles'} ${profiles.map(one => `"${one}"`).join(', ')}`;
  const what = rows.every(({ gateway }) => gateway) ? 'The gateway' : 'Something';
  try {
    await asks.raise(
      {
        kind: 'notice',
        title: `${what} of ${named} is not used`.slice(0, 240),
        why: fitting([...new Set(rows.map(({ sentence }) => sentence))].toSorted()),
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
