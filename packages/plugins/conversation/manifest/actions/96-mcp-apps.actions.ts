/**
 * The MCP App frame in the chat. The two routes it calls are the Ferretry harness's (`APP_GET_ROUTE`, `APP_CALL_ROUTE`): an
 * app action is how a manifest declares that it consumes another package's route, so the chat may name them. Neither is
 * drawn as a button — they are the frame's own two calls, made after the person's consent sheet.
 */
import { appAction } from '@ferretry/kernel/manifest';
import { APP_CALL_ROUTE, APP_GET_ROUTE } from '@ferretry/plugin-ferretry-harness/contract';
import { fragment } from '../kit.ts';

export default fragment({
  app: [
    appAction('mcp-app.screens-status', {
      on: 'ferret',
      label: 'Read screen switches',
      calls: 'POST /v1/mcp/screens/status',
    }),
    appAction('mcp-app.open', { on: 'ferret', label: 'Show app', calls: APP_GET_ROUTE }),
    appAction('mcp-app.call', { on: 'ferret', label: 'Run an app tool', calls: APP_CALL_ROUTE }),
  ],
});
