/**
 * What the sign-in card in a ferret's own chat calls of other packages: the message "Go on" sends (Mailbox's), and the read that
 * says whether Claude Code still shows its "sign-in ended" line (Claude Code's). Neither is needed for Logins to work.
 */
import { appAction } from '@ferretry/kernel/manifest';
import { fragment } from '../kit.ts';

export default fragment({
  app: [
    appAction('login.go-on', { on: 'ferret', label: 'Go on', calls: 'POST /v1/ferrets/:ferretId/send' }),
    appAction('login.tool-line', {
      on: 'ferret',
      label: 'Read whether the tool still says its sign-in ended',
      calls: 'GET /v1/ferrets/:ferretId/prompt',
    }),
  ],
});
