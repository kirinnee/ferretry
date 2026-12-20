/** Shell text must be literal argv: no quoting, expansion, redirection, options or second command. */
function paths(tokens: readonly string[]): readonly string[] | undefined {
  if (tokens.length < 1 || tokens.length > 100) return undefined;
  for (const token of tokens) {
    if (token.startsWith('-') || !/^(?:\/|\.\/)?[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+)*$/u.test(token))
      return undefined;
    const parts = token.replace(/^(?:\/|\.\/)/u, '').split('/');
    if (parts.some(part => ['.', '..', '.git', '.fy-trash'].includes(part.toLowerCase()))) return undefined;
  }
  return tokens;
}

/** The exact self-checking command the fixed rule may approve. Ferrets independently checks every path again. */
export function fyRmPaths(command: string): readonly string[] | undefined {
  const tokens = command.split(' ');
  return tokens[0] === 'fy' && tokens[1] === 'rm' ? paths(tokens.slice(2)) : undefined;
}

/** Only an unambiguous plain deletion can be offered the trash hint; scripts and other delete forms keep the generic hint. */
export function deletionPaths(command: string): readonly string[] | undefined {
  const [head, ...tokens] = command.split(' ');
  if (!['rm', 'rmdir', 'unlink'].includes(head ?? '')) return undefined;
  let at = 0;
  if (head === 'rm') {
    while (at < tokens.length && /^-(?:[rfR]+|-recursive|-force)$/u.test(tokens[at] ?? '')) at++;
    if (tokens[at] === '--') at++;
  }
  return paths(tokens.slice(at));
}
