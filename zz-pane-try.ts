const p = await import(process.cwd() + '/packages/plugins/terminals/daemon/lib/tmux/pane.ts');
const rule = '─'.repeat(60);
const cases: Record<string, string> = {
  'stand-in, log in': '> (voice) Please fix the log in redirect, and run the tests again.\nworking\n> ',
  'stand-in, login': '> (voice) Please fix the login redirect, and run the tests again.\nworking\n> ',
  'claude, log in above': `❯ (voice) Please fix the log in redirect, and run the tests again.\n\n⏺ I look at it now.\n\n${rule}\n❯ \n${rule}\n  ? for shortcuts`,
  'claude, reply says sign in': `⏺ You have to sign in at the page first.\n\n${rule}\n❯ \n${rule}\n  ? for shortcuts`,
  'claude, no word': `⏺ You have to open the page first.\n\n${rule}\n❯ \n${rule}\n  ? for shortcuts`,
};
for (const [name, pane] of Object.entries(cases)) {
  const f = p.parsePaneFrame ?? undefined;
  const lines = pane.split('\n'); const y = name.startsWith('stand-in') ? lines.length - 1 : lines.length - 3;
  console.log(name, '| dialog:', p.paneBlockingPrompt(pane), '| ready:', p.promptIsReady?.(pane, y, 2));
}
