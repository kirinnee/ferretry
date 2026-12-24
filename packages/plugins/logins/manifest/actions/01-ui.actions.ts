/**
 * What Logins draws: its panels in Settings and in other pages' slots, and its settings tab.
 *
 * One fragment, not one per feature: a panel's place in `ui.panels` is part of the built manifest and the order the
 * panels were first declared in is not grouped by feature (the local-models panel sits beside the token login's, the
 * quota readout after them), so splitting them would move an entry.
 */
import { panel, settingsTab } from '@ferretry/kernel/manifest';
import {
  ADD_RUNTIME_LOGIN_SLOT,
  ADD_RUNTIME_SIGN_IN_SLOT,
  CLAUDE_CODE_SIGN_IN_SLOT,
  CODEX_SIGN_IN_SLOT,
} from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  ui: {
    // Today these live in Settings › Machines › Sign-ins; What is left and the signed-out lines sit on a computer's first page.
    panels: [
      panel('settings', { id: 'sign-ins', order: 10 }),
      panel('settings', { id: 'add-login', order: 11 }),
      panel('settings', { id: 'claude-code-login', order: 12 }),
      panel('settings', { id: 'codex-login', order: 13 }),
      panel('settings', { id: 'token-login', order: 14 }),
      panel('settings', { id: 'local-models', order: 14 }),
      panel('home.left', { id: 'left', order: 10 }),
      panel('home.needs', { id: 'signed-out', order: 20 }),
      panel('home.needs', { id: 'paused', order: 25 }),
      // The sign-in a chat's own ferret waits for, above its message box: after Claude Code's cards (20, 30), before the agenda line
      // (40) and the open asks (41). Conversation owns the slot; Logins imports nothing of it.
      panel('conversation.above-composer', { id: 'ferret-sign-in', order: 35 }),
      // The card a ferret asks for with `fy show sign-in`, beside the row of that command.
      panel('conversation.row', { id: 'show-sign-in', order: 20 }),
      // A harness's own first-run "Sign in" page offers one slot each (r10 O7/O10); the sign-in drawn there is Logins'.
      panel(CLAUDE_CODE_SIGN_IN_SLOT, { id: 'claude-code-sign-in', order: 10 }),
      panel(CODEX_SIGN_IN_SLOT, { id: 'codex-sign-in', order: 10 }),
      // Runtimes' Add runtime page offers these two (its contract/slots.ts): a login is added and signed in right there.
      panel(ADD_RUNTIME_LOGIN_SLOT, { id: 'add-runtime-login', order: 10 }),
      panel(ADD_RUNTIME_SIGN_IN_SLOT, { id: 'add-runtime-sign-in', order: 10 }),
    ],
    settings: [settingsTab('logins', { icon: 'log-in', group: 'agents', label: 'Logins', order: 25 })],
  },
});
