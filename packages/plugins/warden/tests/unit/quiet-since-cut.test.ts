import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import { transcriptQuietSinceCut } from '../../daemon/quiet-since-cut.ts';

/** Whether a limit-cut ferret's transcript still ends where the limit cut it, so nobody wrote since. */

const tailOf = (events: readonly unknown[] | 'refused' | 'throws'): Pick<ConversationApi, 'transcriptEvents'> => ({
  transcriptEvents: (async () => {
    if (events === 'throws') throw new Error('transcript gone');
    if (events === 'refused') return { ok: false, error: { code: 'not_found' } };
    return { ok: true, value: { events } };
  }) as unknown as ConversationApi['transcriptEvents'],
});

const message = (role: string, inputSource?: string) => ({
  kind: 'message',
  role,
  text: 'words',
  ...(inputSource === undefined ? {} : { inputSource }),
});

const quiet = async (events: readonly unknown[] | 'refused' | 'throws') =>
  await transcriptQuietSinceCut(tailOf(events), 'f1' as FerretId);

describe('the transcript since the limit cut a ferret', () => {
  it('should read as quiet when the newest thing is the agent’s own message or the harness’s own line', async () => {
    // Assert
    should(await quiet([message('user'), message('assistant')])).equal(true);
    should(await quiet([message('assistant'), message('user', 'harness')])).equal(true);
  });

  it('should read as written-since when a person or Ferretry typed after the cut, or a tool call or its result is the newest', async () => {
    // Assert
    should(await quiet([message('assistant'), message('user')])).equal(false);
    should(await quiet([message('assistant'), message('user', 'person')])).equal(false);
    should(await quiet([message('assistant'), { kind: 'tool-call' }])).equal(false);
    should(await quiet([message('assistant'), { kind: 'tool-result' }])).equal(false);
  });

  it('should skip events that are none of those when looking for the newest, and read nothing from an empty or unreadable tail', async () => {
    // Assert
    should(await quiet([message('assistant'), { kind: 'status' }])).equal(true);
    should(await quiet([{ kind: 'status' }])).be.undefined();
    should(await quiet([])).be.undefined();
    should(await quiet('refused')).be.undefined();
    should(await quiet('throws')).be.undefined();
  });
});
