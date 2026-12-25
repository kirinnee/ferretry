/** The hooks Logins takes (one per login kind) and offers (who uses a login, its budget, its quota, the tool renewals). */
import { Logins } from '@ferretry/core-ferrets/contract';
import { DoctorChecks } from '@ferretry/kernel/contract';
import {
  LOGIN_KINDS,
  LoginsBudget,
  LoginsHarnessPrograms,
  LoginsHostAccount,
  LoginsQuota,
  LoginsRequestReminders,
  LoginsToolRenewals,
  LoginsUsedBy,
} from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  hooks: {
    takes: [...LOGIN_KINDS.map(kind => ({ hook: Logins, key: kind })), { hook: DoctorChecks }],
    // Which runtimes use a login: Runtimes answers, so a removal can be refused while one still does (`LoginsUsedBy`).
    // The installed tools the refresher renews: Tools answers (`LoginsToolRenewals`); with no provider there is no tool to renew.
    // The reminder asking ahead leaves to a sender: Agenda answers (`LoginsRequestReminders`); with no provider none is sent.
    offers: [
      { hook: LoginsUsedBy },
      // The two account ids of the terminal's own sign-in, for a move onto it: Runtimes answers (it already opens that file).
      { hook: LoginsHostAccount },
      // Where each harness's program is now: Claude Code and Codex answer with the lookup their own starts use.
      { hook: LoginsHarnessPrograms },
      { hook: LoginsBudget },
      { hook: LoginsQuota },
      { hook: LoginsToolRenewals },
      { hook: LoginsRequestReminders },
    ],
  },
});
