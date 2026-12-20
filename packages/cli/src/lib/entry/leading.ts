/**
 * The flags before the verb, read the one way both the entry's routing rule (`route.ts`) and the router (`run.ts`) read
 * them. Pure. `--help` and `--version` anywhere in the leading flags answer at once; any other leading flag is refused by
 * name (the string returned).
 */
export interface Leading {
  readonly asOwner: boolean;
  readonly help: boolean;
  readonly version: boolean;
  readonly rest: readonly string[];
}

export function leadingFlags(argv: readonly string[]): Leading | string {
  let asOwner = false;
  let help = false;
  let version = false;
  let index = 0;
  for (; index < argv.length; index += 1) {
    const token = argv[index] as string;
    if (!token.startsWith('-')) break;
    if (token === '--as-owner') asOwner = true;
    else if (token === '--help' || token === '-h') help = true;
    else if (token === '--version' || token === '-v') version = true;
    else return token;
  }
  return { asOwner, help, version, rest: argv.slice(index) };
}
