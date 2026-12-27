import type { InstallHarnessProps } from './install-harness.tsx';

/** What the Install of a missing tool needs: the machine's client, and what to do once it is installed. */
export type InstallHere = Pick<InstallHarnessProps, 'client' | 'onInstalled'>;

/** A rename or a removal the person opened, by the runtime's stored name. */
export interface RuntimeAct {
  readonly kind: 'rename' | 'remove';
  readonly name: string;
}
