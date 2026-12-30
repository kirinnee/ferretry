import type { FerretId, FerretWorkRule, WorkRuleEvent } from '../../../contract/index.ts';

/** How long the rules are waited for: under the 2 s a harness's hook waits for the daemon, so a slow rule never reads as a silent daemon. */
export const WORK_RULE_WAIT_MS = 1_500;

export interface WorkRulePorts {
  readonly rules: () => readonly FerretWorkRule[];
  readonly sleep: (ms: number) => Promise<void>;
  readonly warn: (sentence: string) => void;
}

/**
 * What the rules say to a ferret at one of its two moments: every note, or the first refusal. They are asked at the same time, so two slow ones cost
 * one wait. FAIL OPEN: a rule that throws or is
 * late says nothing, and only the log hears of it, with the name of the moment and no text of the ferret's.
 */
export async function wordOfRules(
  ports: WorkRulePorts,
  ferret: FerretId,
  event: WorkRuleEvent,
): Promise<string | undefined> {
  const late = Symbol('late');
  const wordOf = async (rule: FerretWorkRule): Promise<string> => {
    try {
      const word = await Promise.race([
        event === 'prompt' ? rule.note(ferret) : rule.handOver(ferret),
        ports.sleep(WORK_RULE_WAIT_MS).then(() => late),
      ]);
      if (typeof word !== 'symbol') return word?.trim() ?? '';
      ports.warn(`a work rule did not answer ${ferret} in time (${event})`);
    } catch (error) {
      ports.warn(
        `a work rule could not answer ${ferret} (${event}): ${error instanceof Error ? error.name : 'unknown error'}`,
      );
    }
    return '';
  };
  const said = (await Promise.all(ports.rules().map(wordOf))).filter(word => word !== '');
  if (said.length === 0) return undefined;
  return event === 'prompt' ? said.join('\n') : said[0];
}

/**
 * ALL a harness's hook can hear from here, in the shape Claude and Codex both read. The script prints it as it came and the harness obeys it,
 * so the type holds no "allow", no "ask" and no changed command: any of them would skip or change the question a person is asked.
 */
export type HookOutput =
  | { readonly hookSpecificOutput?: undefined }
  | { readonly hookSpecificOutput: { readonly hookEventName: 'UserPromptSubmit'; readonly additionalContext: string } }
  | {
      readonly hookSpecificOutput: {
        readonly hookEventName: 'PreToolUse';
        readonly permissionDecision: 'deny';
        readonly permissionDecisionReason: string;
      };
    };

/** The word as the hook's own output; none is `{}`, which says nothing and stops nothing. */
export const hookOutput = (event: WorkRuleEvent, word: string | undefined): HookOutput => {
  if (word === undefined) return {};
  return {
    hookSpecificOutput:
      event === 'prompt'
        ? { hookEventName: 'UserPromptSubmit', additionalContext: word }
        : { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: word },
  };
};
