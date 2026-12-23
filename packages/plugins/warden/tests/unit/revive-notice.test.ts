import { describe, it } from 'bun:test';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { reviveNoticeWords } from '../../daemon/lib/revive-notice.ts';

const LONG = 'A-very-long-callsign-that-keeps-going-and-going-and-going';
const ID = 'mxko2u9z-c3d4b16d';

describe('reviveNoticeWords', () => {
  for (const name of ['Willow', LONG, undefined, ID]) {
    it(`should say a ferret left stopped in plain words for ${String(name)}`, () => {
      const words = reviveNoticeWords({ kind: 'cap', sessionId: ID, times: 3 }, name);
      checkNoticeWords({
        title: words.subject,
        why: words.why,
        context: words.context,
        howToResolve: words.howToResolve,
      });
      should(words.subject).endWith('was left stopped');
      should(words.subject).not.containEql(ID);
    });
  }

  it('should say the pause with its end in Pacific time and the day', () => {
    const words = reviveNoticeWords(
      {
        kind: 'breaker',
        sessionId: ID,
        seen: '2 sessions died again within 2 minutes of being revived',
        until: '2026-12-24T18:00:00.000Z',
      },
      'Willow',
    );
    checkNoticeWords({
      title: words.subject,
      why: words.why,
      context: words.context,
      howToResolve: words.howToResolve,
    });
    should(words.subject).equal('Auto-revive is paused');
    should(words.why).equal(
      'Revived ferrets kept dying, so Warden paused auto-revive until Thu, Dec 24, 10:00 AM PST. Nothing to do.',
    );
    should(words.context).containEql('2 sessions died again within 2 minutes of being revived');
    should(words.context).containEql('`revive.enabled: false`');
  });

  it('should still say the pause when the end cannot be read', () => {
    const words = reviveNoticeWords(
      { kind: 'breaker', sessionId: ID, seen: 'sessions died', until: 'later' },
      undefined,
    );
    checkNoticeWords({
      title: words.subject,
      why: words.why,
      context: words.context,
      howToResolve: words.howToResolve,
    });
    should(words.why).equal('Revived ferrets kept dying, so Warden paused auto-revive. Nothing to do.');
    should(words.context).containEql('It started with one ferret.');
  });
});
