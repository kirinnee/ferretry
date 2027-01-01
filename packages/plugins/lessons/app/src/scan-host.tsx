import type { ComponentProps } from 'react';
import { useLessonsFerrets } from './api.ts';
import { ScanDialog } from './scan-dialog.tsx';

/**
 * The scan dialog with the directory of ferrets it picks from. Mounted only while the dialog is open: on a machine with thousands of ferrets
 * the directory is the longest answer by far, and read with a page or the options it held up every other line of them.
 */
export function ScanHost(props: Omit<ComponentProps<typeof ScanDialog>, 'ferrets'>) {
  return <ScanDialog {...props} ferrets={useLessonsFerrets(props.connection)} />;
}
