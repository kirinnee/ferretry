import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { ToolHandler } from '@ferretry/kernel/manifest';
import type { SignInResult } from '../../../contract/sign-in-tool.ts';
import type { SignInTool } from './service.ts';

/**
 * THE `sign_in` TOOL'S DOOR (W1-13): a ferret's call only (a person has no ferret to sign in for), its answer in words and
 * as data, every sentence through the vault redactor. The answer is one of {@link SignInResult}'s three and holds no
 * username, value or cookie by its shape; the redactor is the second wall.
 */
const NOT_AN_AGENT = 'Only an agent calls sign_in: a person signs in on the page themselves.';

/** The sentence a ferret reads for one answer. */
export function signInWords(result: SignInResult): string {
  switch (result.status) {
    case 'signed-in':
      // A front page is open to anybody: no step there is no proof, so the ferret reads what was seen and what to do next.
      if (result.noStep === true)
        return `No sign-in step shows at that address, and ${result.account.label} signed in there before in browser profile ${result.profile}. Open the site as usual. If it still asks to sign in, call sign_in again with the address of its login page.`;
      return `Signed in as ${result.account.label} in browser profile ${result.profile}. Open the site as usual; its page is signed in.`;
    case 'waiting':
      // The machine's own window ends with the page signed in: a second sign_in would open another window and find no step.
      if (result.window === 'machine')
        return `Waiting on the owner: request ${result.request} is open for them to answer. Wait with input_wait, then open the site with browser_open; its page is signed in.`;
      return `Waiting on the owner: request ${result.request} is open for them to answer. Do not retry now; call sign_in again after they answer.`;
    case 'stopped':
      return `Stopped at ${result.step} for ${result.login}: ${result.why}`;
  }
}

export function signInToolHandler(
  service: Pick<SignInTool, 'run'>,
  redact: (text: string) => Promise<string>,
): ToolHandler {
  return async (call, input) => {
    if (!isFerretCall(call)) return { text: NOT_AN_AGENT, isError: true };
    const ferret = ferretOf(call);
    if (ferret === undefined) return { text: NOT_AN_AGENT, isError: true };
    const result = await service.run(ferret, input);
    return { text: await redact(signInWords(result)), isError: result.status === 'stopped', data: result };
  };
}
