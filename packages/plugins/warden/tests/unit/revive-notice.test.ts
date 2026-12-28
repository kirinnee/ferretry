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

  it('should say, word for word, a ferret left stopped after computer restarts: its own sentence and the cap of six', () => {
    const words = reviveNoticeWords({ kind: 'cap', sessionId: ID, times: 6, restart: true }, 'Willow');
    checkNoticeWords({
      title: words.subject,
      why: words.why,
      context: words.context,
      howToResolve: words.howToResolve,
    });
    should(words.subject).equal('Willow was left stopped');
    should(words.why).equal(
      'Warden brought it back after a computer restart 6 times in an hour and the computer went down again, so it stays stopped. Resume it yourself once you know why.',
    );
    should(words.context.split('\n')[0]).equal(
      'Auto-revive brings one ferret back after a computer restart at most 6 times an hour, so a ferret that takes the computer down cannot loop.',
    );
    should(words.context.split('\n')[1]).equal(`Resume it with \`fy resume ${ID}\`.`);
  });

  it('should keep the old words for a ferret left stopped without a computer restart', () => {
    const words = reviveNoticeWords({ kind: 'cap', sessionId: ID, times: 3 }, 'Willow');
    should(words.why).equal(
      'Warden brought it back 3 times in an hour and it died again, so it stays stopped. Resume it yourself once you know why.',
    );
    should(words.context.split('\n')[0]).equal(
      'Auto-revive brings one ferret back at most 3 times an hour, so a crash cannot loop.',
    );
  });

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
