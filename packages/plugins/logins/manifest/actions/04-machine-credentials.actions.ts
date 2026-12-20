import { MachineCredentials } from '@ferretry/core-ferrets/contract';
import { fragment } from '../kit.ts';

export default fragment({
  hooks: {
    takes: [
      { hook: MachineCredentials, key: 'antigravity' },
      { hook: MachineCredentials, key: 'kiro' },
    ],
  },
});
