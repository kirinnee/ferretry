/**
 * What a failed Codex start was showing, as a sentence with the next step. Codex opens on questions of its own (read off real
 * panes, 0.163.0 to 0.170.0: `tests/fixtures/dialogs`), and a start that meets one never takes its task.
 * Pure: the screen is matched by the question's own fixed words, a whole row each, and never quoted.
 */
import { codexLaunchFailure } from '@ferretry/plugin-runtimes/contract';

const NEXT = 'Start an interactive Codex ferret without a task, answer it in its terminal, then send it the task.';

const SCREENS: readonly { readonly row: RegExp; readonly sentence: string }[] = [
  {
    row: /^hooks need review$/iu,
    sentence: `Codex did not take the task: it is asking you to review hooks ("Hooks need review"). ${NEXT}`,
  },
  {
    row: /^welcome to codex\b/iu,
    sentence:
      'Codex did not take the task: it asked to sign in. ChatGPT login: sign in under Settings › Logins or run codex login, then start again. Login with its own key: the provider did not accept or get the key; check the key and address in Settings › Logins.',
  },
  {
    row: /^folder access$/iu,
    sentence: `Codex did not take the task: it is asking whether to trust the folder. ${NEXT}`,
  },
  {
    row: /^(?:✨\s*)?update available\b/iu,
    sentence: `Codex did not take the task: it is offering an update. ${NEXT}`,
  },
  {
    row: /^usage limit reached$/iu,
    sentence:
      'Codex did not take the task: this login is at its usage limit. Pick another login, or wait until the limit resets, then start again.',
  },
  {
    row: /^meet gpt-\S+/iu,
    sentence: `Codex did not take the task: it is asking whether to change to a newer model. ${NEXT}`,
  },
];

/** The sentence for the screen a failed start left, or `undefined` when it shows nothing this knows. */
export function codexStartFailure(screen: string): string | undefined {
  const offline = codexLaunchFailure(screen);
  if (offline !== undefined) return offline;
  const rows = screen.split('\n').map(row => row.trim());
  return SCREENS.find(each => rows.some(row => each.row.test(row)))?.sentence;
}
