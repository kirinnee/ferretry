import { Button } from '@ferretry/app/ui';
import { useCompose } from './context.tsx';
import { pendingLabel } from './pending.ts';

/** The **Review** button at the head of a pull request: opens the review sheet, and says how many line comments wait for it. */
export function ReviewButton({ open, inline = false }: { readonly open: boolean; readonly inline?: boolean }) {
  const { openReview, pending } = useCompose();
  if (!open) return null;
  const button = (
    <Button data-review-open={pending.length} onClick={openReview} size="sm" type="button" variant="primary">
      {pendingLabel(pending.length)}
    </Button>
  );
  return inline ? button : <div className="flex justify-end">{button}</div>;
}
