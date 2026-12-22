/**
 * The reminder slot Logins declares (W1-21): only Agenda may fill it, what it is handed is plain data, what it answers is a yes or a
 * no, and Logins holds no port to Agenda.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { Log } from '@ferretry/kernel/contract';
import { HookEngine } from '@ferretry/kernel/host';
import { definePlugin } from '@ferretry/kernel/manifest';
import { LoginsRequestReminders, ReminderOutcomeSchema, RequestReminderSchema } from '../../../contract/index.ts';
import manifest from '../../../manifest.ts';

const silent: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silent,
};
const never = () => ({ promise: new Promise<'timeout'>(() => undefined), cancel: () => undefined });
const taker = (id: string, key = 'agenda') =>
  definePlugin({
    id,
    title: id,
    version: '5.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: LoginsRequestReminders, key: key as 'agenda' }] },
  });

describe('the reminder slot', () => {
  it('names one key and one taker', () => {
    should(LoginsRequestReminders.name).equal('logins.request-reminders');
    should(LoginsRequestReminders.takers).eql(['agenda']);
    should(LoginsRequestReminders.key.safeParse('agenda').success).be.true();
    should(LoginsRequestReminders.key.safeParse('tools').success).be.false();
  });

  it('the kernel’s own rule refuses every other plugin by name, so none can pose as Agenda', () => {
    for (const id of ['tools', 'usage', 'runtimes', 'access']) {
      const { refusals } = HookEngine.plan([manifest, taker(id)], silent, never);
      should(refusals).have.length(1);
      should(refusals[0]?.sentence).containEql(`${id} may not take`);
      should(refusals[0]?.sentence).containEql('only agenda may');
    }
  });

  it('refuses a key the hook does not define, even from Agenda, and lets Agenda take the right one', () => {
    const wrong = HookEngine.plan([manifest, taker('agenda', 'tools')], silent, never).refusals;
    should(wrong).have.length(1);
    should(wrong[0]?.sentence).containEql('which the hook does not define');
    should(HookEngine.plan([manifest, taker('agenda')], silent, never).refusals).eql([]);
  });

  it('accepts only an object that can remind', () => {
    const accepts = (value: unknown) => LoginsRequestReminders.value?.safeParse(value)?.success;
    should(accepts({ remind: async () => true })).be.true();
    for (const bad of [null, 'agenda', {}, { remind: 1 }]) should(accepts(bad)).be.false();
  });

  it('hands over a key and a Request reference and nothing else', () => {
    should(RequestReminderSchema.safeParse({ key: 'signin:renewals:A42', request: 'A42' }).success).be.true();
    for (const bad of [
      {},
      { key: 'k' },
      { key: '', request: 'A42' },
      { key: 'k', request: 'A42', title: 'private login name' },
      { key: 'k\n', request: 'A42' },
    ])
      should(RequestReminderSchema.safeParse(bad).success).be.false();
  });

  it('answers a plain yes or no', () => {
    should(ReminderOutcomeSchema.safeParse(true).success).be.true();
    should(ReminderOutcomeSchema.safeParse(false).success).be.true();
    for (const bad of [undefined, null, 'sent', 1, { sent: true }])
      should(ReminderOutcomeSchema.safeParse(bad).success).be.false();
  });

  it('Logins holds no port to Agenda or Tools', () => {
    const held = [...Object.keys(manifest.uses ?? {}), ...Object.keys(manifest.needs ?? {})];
    should(held).not.containEql('agenda');
    should(held).not.containEql('tools');
  });
});
