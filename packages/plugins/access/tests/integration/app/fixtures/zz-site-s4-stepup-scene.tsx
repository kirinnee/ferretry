/** THROWAWAY (website pictures): the REAL StepUpDialog asking for a passkey to add a device, made-up machine. */
import { createRoot } from 'react-dom/client';
import { StepUpDialog } from '../../../../app/features/step-up/step-up-dialog.tsx';
import { stepUpAct } from '../../../../app/lib/grants.ts';
import { StepUpGate } from '../../../../app/lib/step-up-gate.ts';
import type { StepUpDemand } from '@ferretry/core-gate/contract';
import { daemonConnection } from '../../../../app/shell-grants.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const machine = daemonConnection({ daemonId: 'fake-daemon', baseUrl: 'http://127.0.0.1:1', deviceId: 'fake-device' });
const gate = new StepUpGate({
  ceremony: async () => undefined,
  describe: () => 'The passkey confirmation did not finish. Try again.',
  firstPasskey: async () => false,
  ownerCommand: async () => undefined,
});
void gate.require(machine, stepUpAct({ capability: 'pairing', axis: 'use', act: 'add-device' } as StepUpDemand));
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(<StepUpDialog gate={gate} machineName={() => 'nova-desktop'} />);
