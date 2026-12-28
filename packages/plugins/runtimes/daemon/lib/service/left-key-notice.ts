/**
 * ONE NOTICE FOR THE OWNER when an address or a key of a profile does not count beside its login: a gateway that worked until an update would
 * else stop without a word. It names the profiles and says what keeps the gateway working (`contract/left-key.ts`). It is raised after a
 * start and kept under one request id for life, so a restart never says it again; what comes later is said on the runtime's page and at
 * its start. It goes by itself when no runtime leaves anything out any more.
 */
import {
  AskConflictError,
  type AsksApiV2,
  clipLines,
  closeRequest,
  idInWords,
  NOTICE_BUZZ_URGENCY,
  NOTICE_TITLE_LENGTH,
  RaiseKeySchema,
} from '@ferretry/core-asks/contract/v2';
import { leavesGateway, leavesKey, notUsedSentence } from '../../../contract/left-key.ts';
import type { RuntimeView } from '../../../contract/index.ts';

const NOTICE = 'runtimes.left-key';

/** The longest the list may be; the rest is on each runtime's page. */
const LONGEST = 16_000;

type OnLogin = Pick<RuntimeView, 'profile' | 'beside'> & { readonly credential: { readonly id: string } };

const rowsOf = (runtimes: readonly OnLogin[]) =>
  runtimes.flatMap(({ profile, credential, beside }) => {
    const sentence = notUsedSentence({ profile, login: credential.id, beside });
    const leftOut = beside?.leftOut ?? [];
    return sentence === undefined
      ? []
      : [{ profile, sentence, gateway: leavesGateway(leftOut), key: leavesKey(leftOut) }];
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

/** The words: who and what in the title, what to do in the first line, and each profile with its own way below. */
function wordsOf(rows: ReturnType<typeof rowsOf>) {
  const profiles = [...new Set(rows.map(({ profile }) => profile))];
  const gateway = rows.every(row => row.gateway);
  const many = profiles.length > 1;
  const title = (whose: string) =>
    gateway
      ? `The gateway${many ? 's' : ''} of ${whose} ${many ? 'are' : 'is'} not used`
      : `Settings of ${whose} are not used`;
  const named = title(`"${profiles[0] ?? ''}"`);
  const short = named.length <= NOTICE_TITLE_LENGTH && idInWords(named) === undefined;
  const what = gateway ? 'A gateway in a profile is not used' : 'Settings in a profile are not used';
  const way = rows.some(({ key }) => key)
    ? 'What to change stands below, for each profile.'
    : 'To use a gateway, put its address on the login, under Settings › Logins.';
  return {
    title: many ? title(`${String(profiles.length)} profiles`) : short ? named : title('a profile'),
    why: `${what}: its login is for an account. ${way}`,
    context: clipLines([...new Set(rows.map(({ sentence }) => sentence))].toSorted().join('\n'), LONGEST),
  };
}

/** After a start: the one notice, or its end. */
export async function noticeLeftOut(
  asks: Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close'> | undefined,
  runtimes: readonly OnLogin[],
): Promise<void> {
  const rows = rowsOf(runtimes);
  if (asks === undefined) return;
  if (rows.length === 0) return await endNoticeWhenSettled(asks, runtimes);
  try {
    await asks.raise(
      {
        kind: 'notice',
        ...wordsOf(rows),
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
