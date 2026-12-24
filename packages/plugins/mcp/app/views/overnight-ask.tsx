/**
 * The ONE renderer MCP registers for its asks (`ask:overnight-sign-ins`; a renderer key is part of the contract, so no second one is
 * added), told apart by the raise key the Agenda hands it as data: the evening "Sign in before bed" card for the evening key, the
 * repository-files approval for `mcp.repo-files:`, and NOTHING for any other MCP ask (the "Sign in again" asks carry a context this
 * card cannot read, and drawing it anyway said a list "could not be read").
 */
import type { PluginClient, RendererProps } from '@ferretry/kernel/manifest';
import type { ReactNode } from 'react';
import { controlState, useViewPlace } from '@ferretry/app';
import { z } from 'zod';
import { eveningKey } from '../../contract/evening.ts';
import { EveningSignInsView } from './evening-sign-ins.tsx';
import { RepoFilesAskView } from './repo-files-ask.tsx';

/** The raise-key prefix of the repository-files approval ask (`mcp.repo-files:<hash>`), as the daemon files it. */
const REPO_FILES_ASK_PREFIX = 'mcp.repo-files:';
const EVENING_PREFIX = eveningKey('');

const ValueSchema = z.object({
  raiseKey: z.string().optional(),
  /** Empty for the machine's own ask (the evening list), which is about no ferret. */
  ferret: z.string().optional(),
  context: z.string().optional(),
});

const APPROVE_ROUTE = 'POST /v1/ferrets/:ferretId/mcp/repo-files/approve';

/** Whether this device may approve (the daemon decides again); outside a per-daemon view the daemon's own refusal is the answer. */
function useCanApprove(): boolean {
  const place = useViewPlace();
  if (place === null) return true;
  const state = controlState(place.authorityOf(APPROVE_ROUTE));
  return state.shown && state.enabled;
}

export const createOvernightAsk = (client: PluginClient) =>
  function OvernightAsk(props: RendererProps): ReactNode {
    const canControl = useCanApprove();
    const parsed = ValueSchema.safeParse(props.value);
    const key = parsed.success ? (parsed.data.raiseKey ?? '') : '';
    if (key.startsWith(REPO_FILES_ASK_PREFIX)) {
      const ferret = parsed.success ? parsed.data.ferret : undefined;
      if (ferret === undefined || ferret === '') return null;
      return (
        <RepoFilesAskView
          canControl={canControl}
          client={client}
          context={parsed.success ? parsed.data.context : undefined}
          ferretId={ferret}
        />
      );
    }
    return key.startsWith(EVENING_PREFIX) ? <EveningSignInsView {...props} /> : null;
  };
