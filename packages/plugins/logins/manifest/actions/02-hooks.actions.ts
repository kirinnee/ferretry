/** The hooks Logins takes (one per login kind) and offers (who uses a login, its budget, its quota). */
import { Logins } from '@ferretry/core-ferrets/contract';
import { DoctorChecks } from '@ferretry/kernel/contract';
import { LOGIN_KINDS, LoginsBudget, LoginsQuota, LoginsUsedBy } from '../../contract/index.ts';
import { fragment } from '../kit.ts';

export default fragment({
  hooks: {
    takes: [...LOGIN_KINDS.map(kind => ({ hook: Logins, key: kind })), { hook: DoctorChecks }],
    // Which runtimes use a login: Runtimes answers, so a removal can be refused while one still does (`LoginsUsedBy`).
    offers: [{ hook: LoginsUsedBy }, { hook: LoginsBudget }, { hook: LoginsQuota }],
  },
});
