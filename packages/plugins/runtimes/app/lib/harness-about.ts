/**
 * WHAT A HARNESS IS, in one or two plain sentences, where a person has to choose between two of them (Add runtime) and on the page of
 * a runtime that runs in it. The owner asked twice how to choose between Ferretry's own two, so theirs say what differs. Both finished
 * every task they were measured on with DeepSeek, GLM and MiniMax (2026-12-22, short tasks), so neither is called the one for a
 * strong model; the shell-only one sent 0.62 million tokens to the model where the other sent 1.59.
 * A harness with nothing here has nothing said of it.
 */
const ABOUT: Readonly<Record<string, string>> = {
  'claude-code': 'Anthropic’s coding agent.',
  codex: 'OpenAI’s coding agent.',
  'ferretry-strict': 'Has its own tools for files and search, and keeps long work on track. Good for every model.',
  'ferretry-free': 'Works through the shell only and plans long work itself. Sends less text to the model.',
};

export const harnessAbout = (harness: string): string | undefined => ABOUT[harness];
