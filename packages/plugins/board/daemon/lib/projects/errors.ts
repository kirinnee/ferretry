/** The one code a persistence refusal ever carries. */
const BOARD_SWITCH_UNAVAILABLE_CODE = 'unavailable';

/** What a caller is told when the board switch document is damaged. Fixed, because the HTTP mount puts this message in a 503 body: a message interpolated from the failure would hand every agent on the host the operator's state-home path. */
export const BOARD_SWITCH_UNAVAILABLE_MESSAGE = 'the board switch is damaged and cannot be served';

/** The board switch document the daemon holds but refuses to use: a 503, never the caller's fault. */
export class BoardSwitchUnavailableError extends Error {
  readonly code = BOARD_SWITCH_UNAVAILABLE_CODE;

  /** Which file, and what the decoder made of it. Diagnostic only — never sent to a client. */
  readonly detail: string;

  constructor(detail: string) {
    super(BOARD_SWITCH_UNAVAILABLE_MESSAGE);
    this.name = 'BoardSwitchUnavailableError';
    this.detail = detail;
  }
}
