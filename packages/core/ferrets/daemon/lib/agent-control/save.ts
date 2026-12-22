import {
  ApiError,
  type ApiRequest,
  type ApiResponse,
  type ConfigPort,
  countConfigProblems,
  jsonResponse,
} from '@ferretry/kernel/contract';
import {
  type AgentControlSaveAnswer,
  AgentControlSaveSchema,
  effectiveAgentControl,
  LimitsConfigFile,
  limitsLoosen,
} from '../../../contract/index.ts';
import { parseBody } from '../http/body.ts';

/** What the save needs of the kernel: this plugin's own `limits.yaml`, through the one writer. */
export type AgentControlSaveConfig = Pick<ConfigPort, 'etag' | 'file' | 'fileState' | 'writeAsOwner'>;

/**
 * `PATCH /v1/ferrets/agent-control`: the person's own save of one or a few switches (docs/config-files.md, rule 3).
 *
 * Only the named switches are sent to the writer, as the owner's patch, merged ONE level into `agentControl`: they are
 * made to the version in effect AND to a change that waits in the same file, so
 * - a switch nobody named never moves (a ferret's waiting `files: true` stays waiting: the waiting text takes the person's
 *   switch too, so it has a NEW etag, and the etag read before the save confirms nothing);
 * - a switch the person names replaces a waiting change of that same switch (their newer word wins), and the answer says so;
 * - what loosens is judged by Gate's own judge exactly as `PUT /v1/config/file` asks it (the same writer), so a caller
 *   that may not loosen gets the change HELD, never put into effect, and a ferret never reaches this code (a person route).
 * The answer is the version IN EFFECT afterwards, never the text on disk.
 */
export function agentControlSave(config: AgentControlSaveConfig): (request: ApiRequest) => Promise<ApiResponse> {
  return async request => {
    const { etag, ...switches } = await parseBody(request, AgentControlSaveSchema);
    const before = config.fileState(LimitsConfigFile);
    const inEffectBefore = config.file(LimitsConfigFile);
    const outcome = await config.writeAsOwner(
      LimitsConfigFile,
      undefined,
      { patch: { agentControl: switches }, within: ['agentControl'] },
      etag === undefined ? {} : { ifMatch: etag },
    );
    if (outcome.kind === 'conflict')
      throw new ApiError(
        409,
        'limits.yaml changed since it was read; read it again and redo the change',
        'config_conflict',
      );
    if (outcome.kind === 'refused') {
      // The same count sentence as PUT /v1/config/file: the file's own words (a ferret wrote them) never reach a person's screen.
      const count = countConfigProblems(outcome.issues);
      throw new ApiError(
        422,
        `limits.yaml does not check (${String(count)} ${count === 1 ? 'problem' : 'problems'}); nothing was written`,
        'config_invalid',
      );
    }
    const after = config.fileState(LimitsConfigFile);
    const inEffectAfter = config.file(LimitsConfigFile);
    // A waiting sentence that came into effect WITH this save (the person turned that same switch ON, and may loosen) was
    // not taken out: it is in effect, so it is never said to be "replaced".
    const cameIn = inEffectAfter === undefined ? [] : limitsLoosen(inEffectBefore, inEffectAfter);
    const waiting = after.state === 'held' ? after.sentences : [];
    const answer: AgentControlSaveAnswer = {
      outcome: outcome.kind === 'held' ? 'pending' : 'applied',
      etag: outcome.etag,
      agentControl: effectiveAgentControl(config.file(LimitsConfigFile)),
      waiting: [...waiting],
      // What the person's word took out of a waiting change: its sentences that no longer wait.
      replaced:
        before.state === 'held'
          ? before.sentences.filter(sentence => !waiting.includes(sentence) && !cameIn.includes(sentence))
          : [],
      problem: after.state === 'invalid',
    };
    return jsonResponse(answer);
  };
}
