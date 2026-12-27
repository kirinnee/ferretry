import { ApiError, REFUSAL_CODES } from '@ferretry/kernel/contract';
import type { BrowserToolCall } from '../../contract/wire/tool-call.ts';
import type { TabAct } from './sign-in-drive.ts';

/** What a ferret's call is, to a sign-in run watching the tab: a press (naming its box), or any other write (a page it opened names its address). */
export function actOf(call: BrowserToolCall): TabAct {
  if (call.tool === 'browser.click')
    return { by: 'ferret', what: 'click', ...(typeof call.selector === 'string' ? { selector: call.selector } : {}) };
  if (call.tool === 'browser.open' && typeof call.url === 'string')
    return { by: 'ferret', what: 'other', address: call.url };
  return { by: 'ferret', what: 'other' };
}

/** The act runner refused it (a hold, a lock): nothing touched the page. */
export function holdRefused(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    typeof error.code === 'string' &&
    (REFUSAL_CODES as readonly string[]).includes(error.code)
  );
}
