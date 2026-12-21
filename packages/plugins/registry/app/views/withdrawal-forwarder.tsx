import type { BackgroundViewProps } from '@ferretry/app';
import { useEffect } from 'react';
import { attachWithdrawals } from '../lib/withdrawals.ts';

/**
 * The shell's background view that carries publishers' signed lists to THIS paired machine. The shell mounts it once per
 * allowed paired daemon at the frame root, outside every page, so lists reach every machine whatever page is open and
 * whether or not that machine's Registries views were ever drawn. It draws nothing.
 */
export function WithdrawalForwarderView({ daemon, client }: BackgroundViewProps): null {
  useEffect(() => attachWithdrawals(daemon, client), [daemon, client]);
  return null;
}
