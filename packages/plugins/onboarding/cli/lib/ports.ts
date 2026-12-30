/** Where the person answers a question. Absent off a terminal: nothing is ever asked there. */
export interface OnboardPrompt {
  ask(message: string): Promise<string>;
  /**
   * A secret typed with NO echo (never in argv, history, a log or any output). Absent when this terminal cannot hide
   * typing: then a secret is not asked for at all, and the caller says so instead of falling back to `ask`.
   */
  askSecret?(message: string): Promise<string>;
}

/** The terminal's two streams: a report is the command's answer, a warning is everything else. */
export interface OnboardOutput {
  report(text: string): void;
  warn(text: string): void;
}
