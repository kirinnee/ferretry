import { headerLine, type RequestFacts } from '../../lib/sign-in-request.ts';

/** The line every Requests-modal card opens with: which ferret wants which account, on which site and profile. */
export function RequestHeader({ facts }: { readonly facts: RequestFacts }) {
  return (
    <p
      className="m-0 min-w-0 break-words rounded-panel border border-border bg-surface-2 px-3 py-2 text-cell font-medium text-fg"
      data-request-header=""
    >
      {headerLine(facts)}
    </p>
  );
}
