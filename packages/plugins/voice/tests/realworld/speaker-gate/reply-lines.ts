/** What the machine says in every reply episode: the AEC rig's reply (a word alone, then three sentences, about 17 s of Kokoro), so a cell here is comparable with the barge cells. */
export const REPLY_LINES: readonly string[] = [
  'Welcome!',
  'I looked at the login redirect and found the bug.',
  'The session cookie was written after the redirect, so the page never saw it.',
  'I moved the write before the redirect, and the tests pass now.',
];
