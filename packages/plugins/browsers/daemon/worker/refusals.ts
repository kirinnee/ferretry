/**
 * Why the worker shows nothing of a page, in Ferretry's own words. What the browser says of a failure can quote the page and is not passed on, so
 * the worker sends the NAME of one of these and the daemon says the sentence.
 */
export const WORKER_REFUSALS = {
  'page-changed': 'withheld: related pages changed during sensitive field inspection; try again',
  'picture-changed': 'no picture: the page changed during capture, so it is withheld; try again',
  'field-changed':
    'no picture: a password or code field on this page moved or changed during capture, so it is withheld; try again, or read the page as text',
  'not-set-back':
    'no picture: this page did not answer when it was set going again after its last picture, so it is withheld; try again',
  uncovered:
    'no picture: a password or code field on this page could not be covered, so it is withheld; try again, or read the page as text',
  'frame-unread':
    'withheld: a frame of this page could not be checked for sensitive fields; try again, and load the page again if it stays so',
  'export-held':
    "PDF and downloads are withheld because this browser context received a sensitive value; restart this identity's browser to export again",
  'page-export-held':
    'no PDF or file: a card number or another sensitive value stands on this page; try again once it is gone from it',
  unchecked:
    'The browser could not do that, and this page could not be checked for sensitive fields, so nothing of it is shown; look at it again, and load the page again if it stays so',
} as const;
export type WorkerRefusal = keyof typeof WORKER_REFUSALS;

/** The refusal a record names, or nothing for a name this daemon does not know. */
export const workerRefusalOf = (name: unknown): WorkerRefusal | undefined =>
  typeof name === 'string' && Object.hasOwn(WORKER_REFUSALS, name) ? (name as WorkerRefusal) : undefined;

/** Thrown in the worker where one of {@link WORKER_REFUSALS} is the reason. */
export class WorkerRefused extends Error {
  constructor(readonly refusal: WorkerRefusal) {
    super(WORKER_REFUSALS[refusal]);
    this.name = 'WorkerRefused';
  }
}

/** What the record of a failed request says. A failure on a page that could not be checked afterwards keeps the browser's words to itself. */
export function workerFailure(
  error: unknown,
  isChecked: boolean,
  words: (error: unknown) => string,
): { readonly error: string; readonly refusal?: WorkerRefusal } {
  const refusal = error instanceof WorkerRefused ? error.refusal : isChecked ? undefined : 'unchecked';
  return refusal === undefined ? { error: words(error) } : { error: WORKER_REFUSALS[refusal], refusal };
}
