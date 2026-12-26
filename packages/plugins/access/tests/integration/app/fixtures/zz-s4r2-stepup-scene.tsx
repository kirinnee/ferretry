/** THROWAWAY (website pictures, ROUND 2): the REAL StepUpDialog (the passkey prompt), made-up machine. ?kind=once = the one-change note. */
import { createRoot } from 'react-dom/client';
import { StepUpDialog } from '../../../../app/features/step-up/step-up-dialog.tsx';
import { stepUpAct } from '../../../../app/lib/grants.ts';
import { StepUpGate } from '../../../../app/lib/step-up-gate.ts';
import type { StepUpDemand } from '@ferretry/core-gate/contract';
import { daemonConnection } from '../../../../app/shell-grants.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const machine = daemonConnection({ daemonId: 'fake-daemon', baseUrl: 'http://127.0.0.1:1', deviceId: 'fake-device' });
const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
const describe = (): string => 'The passkey confirmation did not finish. Try again.';

// The step-up prompt for one act: adding a device. The act's id is named as the router does when the daemon refuses it,
// so the proof is stamped for that one act (the real Add-a-device flow) and the prompt says so.
const gate = new StepUpGate({ ceremony: async () => undefined, describe, firstPasskey: async () => false, ownerCommand: async () => undefined });
const act = stepUpAct({ capability: 'pairing', axis: 'use', act: 'add-device' } as StepUpDemand);
void gate.require(machine, act, 'explicit', 'add-device' as never);
createRoot(root).render(<StepUpDialog gate={gate} machineName={() => 'home-desktop'} />);
