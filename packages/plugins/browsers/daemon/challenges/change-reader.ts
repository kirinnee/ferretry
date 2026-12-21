import type { BrowserChangeReading, BrowserStepEvidence, BrowserStepInput } from '../../contract/step.ts';
import { passwordLimits } from './password-limits.ts';
import { NOT_A_BOX } from './step-reader.ts';

/**
 * WHAT A CHANGE-PASSWORD PAGE ASKS (W4-1b). Pure: it reads the boxes the page showed by their stated PURPOSE only
 * (`autocomplete=current-password` and `new-password`), the same purpose finder the sign-in reader and the code-box finder use.
 * A box that states no purpose, a second "current" box, a third new-password box or a page that asks for a person's step reads as
 * `unknown`, and the machine then stops before it types anything.
 */
export function readChange(page: Pick<BrowserStepEvidence, 'inputs' | 'verify'>): BrowserChangeReading {
  if (page.verify) return { kind: 'unknown', why: 'verify' };
  const current: BrowserStepInput[] = [];
  const next: BrowserStepInput[] = [];
  for (const input of page.inputs) {
    if (NOT_A_BOX.has((input.type ?? 'text').toLowerCase())) continue;
    const purpose = (input.autocomplete ?? '').toLowerCase().split(/\s+/u);
    // A username the page repeats for a password manager is not a password box.
    if (purpose.includes('username') || purpose.includes('email')) continue;
    if (purpose.includes('new-password')) next.push(input);
    else if (purpose.includes('current-password')) current.push(input);
    else return { kind: 'unknown', why: 'unclear-box' };
  }
  if (next.length === 0) return { kind: 'unknown', why: 'no-form' };
  if (current.length > 1 || next.length > 2) return { kind: 'unknown', why: 'unclear-box' };
  const [first, second] = next as [BrowserStepInput, BrowserStepInput?];
  const limits = passwordLimits(first);
  return {
    kind: 'form',
    ...(current[0] === undefined ? {} : { current: current[0].selector }),
    next: first.selector,
    ...(second === undefined ? {} : { confirm: second.selector }),
    ...(limits === undefined ? {} : { limits }),
  };
}
