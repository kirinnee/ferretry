import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import type { AddMachineSlotProps } from '@ferretry/plugin-remotes/contract';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { AddMachinePanel } from './machine/add-machine-panel.tsx';
import { MachinePanel } from './machine/machine-panel.tsx';
import { WorkerAskSource } from './request/ask-kind.tsx';

/** The shell hands slot props untyped, so what is a function is looked at. */
const yesFromOf = (props: object): AddMachineSlotProps['onYesFrom'] => {
  const { onYesFrom } = props as Partial<AddMachineSlotProps>;
  return typeof onYesFrom === 'function' ? onYesFrom : () => undefined;
};

/**
 * Commands on worker computers (app half): the card of a ferret's question in the one Requests window, and two places in the remotes
 * plugin's Settings › Machines: under each computer, and in "Add a machine".
 */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => ({
      panels: {
        commands: ({ subject }) =>
          subject === undefined ? null : createElement(MachinePanel, { client, worker: subject }),
        'add-machine': props => createElement(AddMachinePanel, { onYesFrom: yesFromOf(props) }),
      },
    }),
  }),
  { background: { asks: WorkerAskSource } },
);
