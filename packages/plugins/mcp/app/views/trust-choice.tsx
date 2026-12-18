/**
 * The scope part of the repository ask (docs/mcp-scopes.md › Trust scopes): how far to trust this repository, and whether
 * servers added to it later run without asking. A repository that something already covers shows no choice, only where it
 * stands. Drawn with the app's own form controls; the default is this repository, riding on (the owner's pick, not yet confirmed).
 */
import type { McpApproveTrust } from '../../contract/index.ts';
import {
  repoName,
  TRUST_COVERED,
  TRUST_NEUTRAL,
  TRUST_ORG_COVERED_TITLE,
  TRUST_PLACE_ONLY,
  TRUST_SCOPE_TITLE,
  type TrustPick,
  trustChoices,
  trustOrgCoveredHelp,
  trustScopeHelp,
} from '../lib/trust-model.ts';

export function TrustChoice({
  trust,
  root,
  pick,
  onPick,
}: {
  readonly trust: McpApproveTrust;
  readonly root: string;
  readonly pick: TrustPick;
  readonly onPick: (pick: TrustPick) => void;
}) {
  const placeOnly =
    trust.placeOnly === true ? (
      <p className="m-0 text-meta text-warn" data-mcp-trust-place-only="">
        {TRUST_PLACE_ONLY}
      </p>
    ) : null;
  const neutral =
    trust.neutral === true ? (
      <p className="m-0 text-meta text-muted" data-mcp-trust-neutral="">
        {TRUST_NEUTRAL}
      </p>
    ) : null;
  if (trust.covered !== undefined && trust.covered !== 'org')
    return (
      <>
        {placeOnly}
        {neutral}
        <p className="m-0 text-meta text-muted" data-mcp-trust-covered={trust.covered}>
          You already trust {repoName(trust, root)} for {TRUST_COVERED[trust.covered]}. This server joins that trust.
        </p>
      </>
    );
  const orgCovered = trust.covered === 'org';
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0" data-mcp-trust="">
      <legend className="p-0 text-cell text-fg">
        {orgCovered
          ? `${repoName(trust, root)} is already under your trusted organization. How far does this server go?`
          : `How far do you trust ${repoName(trust, root)}?`}
      </legend>
      {placeOnly}
      {neutral}
      {trustChoices(trust).map(scope => (
        <label key={scope} className="flex min-w-0 items-start gap-2 text-cell">
          <input
            checked={pick.scope === scope}
            className="mt-1"
            data-mcp-trust-scope={scope}
            name="mcp-trust-scope"
            onChange={() => onPick({ ...pick, scope })}
            type="radio"
          />
          <span className="min-w-0">
            <span className="block text-fg">
              {(orgCovered ? TRUST_ORG_COVERED_TITLE[scope] : undefined) ?? TRUST_SCOPE_TITLE[scope]}
            </span>
            <span className="block break-words text-meta text-muted">
              {orgCovered ? trustOrgCoveredHelp(scope, trust, root) : trustScopeHelp(scope, trust, root)}
            </span>
          </span>
        </label>
      ))}
      <label className="flex min-w-0 items-start gap-2 text-cell">
        <input
          checked={pick.rides || pick.scope === 'org'}
          className="mt-1"
          data-mcp-trust-rides=""
          disabled={pick.scope === 'org'}
          onChange={event => onPick({ ...pick, rides: event.currentTarget.checked })}
          type="checkbox"
        />
        <span className="min-w-0">
          <span className="block text-fg">Approved servers also run on its other branches and worktrees</span>
          <span className="block text-meta text-faint">
            Default, not yet confirmed by you. Only the exact server you approve rides along: one that is added or
            changed asks again. Turn it off and the approval is good only on this branch of this clone.
            {pick.scope === 'org' ? ' An organization always rides.' : ''}
          </span>
        </span>
      </label>
    </fieldset>
  );
}
