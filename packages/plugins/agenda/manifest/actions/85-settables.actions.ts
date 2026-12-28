/**
 * What a person can ask a ferret for in the chat about notices (`fy setting`): which kinds this device shows, and its quiet
 * hours. Each is kept in this browser (`app/features/chat-settings/`), over the same store Settings › Agenda writes, so a
 * ferret can ask and only the person's press changes it, on the device that pressed.
 */
import { manifestFragment, settable } from '@ferretry/kernel/manifest';

const page = { tab: 'agenda' } as const;

/** One kind of notice: on or off for this device. */
const kind = (name: string, title: string, says: readonly string[], note?: string) =>
  settable(`notify.${name}`, {
    where: 'device',
    title,
    says: ['notice', 'notices', 'notification', 'notifications', 'ping', 'pings', 'buzz', 'alert', ...says],
    value: { kind: 'switch' },
    ...(note === undefined ? {} : { note }),
    page,
  });

export default manifestFragment({
  ui: {
    settables: [
      settable('notify.quiet-hours', {
        where: 'device',
        title: 'Quiet hours',
        says: [
          'quiet',
          'night',
          'sleep',
          'ping',
          'pings',
          'pinging',
          'buzz',
          'silence',
          'silent',
          'mute',
          'hours',
          'disturb',
          'notifications',
        ],
        value: { kind: 'times' },
        // True in `shouldShowPush`: quiet hours hide every kind, "needs you" included. And they are this device's own.
        note: 'Quiet hours silence every notice on this device, “needs you” ones too. Other devices are not touched.',
        page,
      }),
      kind('needs-you', 'Notice: a ferret needs you', ['needs', 'waiting', 'question', 'asks']),
      kind('finished', 'Notice: a ferret finished', ['finished', 'done', 'complete', 'completed']),
      kind('failed', 'Notice: a ferret failed', ['failed', 'failure', 'stalled', 'error']),
      kind('new-device', 'Notice: a new device paired', ['device', 'paired', 'pairing']),
      kind('prs', 'Notice: pull requests and CI', ['pr', 'prs', 'ci', 'pull', 'review', 'reviews']),
      kind('requests', 'Notice: a ferret needs your approval', [
        'request',
        'requests',
        'yes',
        'approve',
        'approval',
        'permission',
      ]),
    ],
  },
});
