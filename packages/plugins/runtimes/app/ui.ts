/** Shared browser primitives come from the app shell. */
export {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  SelectBox,
  cn,
  Textarea,
  useDialogFocus,
  useNow,
} from '@ferretry/app/ui';

export const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['finished', 'failed', 'stopped', 'archived']);
