import type { KiroSignInWay } from '../../contract/index.ts';

/** What each way is called on its button, and whose page its link opens. */
export const WAYS: readonly { readonly way: KiroSignInWay; readonly label: string; readonly page: string }[] = [
  { way: 'google', label: 'Google', page: 'Kiro' },
  { way: 'github', label: 'GitHub', page: 'Kiro' },
  { way: 'builder-id', label: 'AWS Builder ID', page: 'AWS' },
];
export const pageOf = (way: KiroSignInWay): string => WAYS.find(item => item.way === way)?.page ?? 'Kiro';

export const ONE_ACCOUNT =
  'The runtimes on this computer’s sign-in then use this one account. Kiro keeps the sign-in, Ferretry never sees it.';
export const OTHER_ACCOUNT = 'A sign-in to another Kiro account is running. Finish it there, or end it here first.';
export const ORGANIZATION =
  'Kiro keeps this sign-in, Ferretry never sees it. An organization’s sign-in works only as this computer’s own, at a terminal.';
export const signedInTo = (name: string): string => `Signed in to ${name}. Choose it at a runtime to use it.`;
export const SIGNED_IN = 'Signed in on this computer.';
export const ALREADY = 'Kiro is signed in on this computer already.';
export const ALL_THE_SAME =
  'Kiro is signed in on this computer all the same: the code was confirmed just as the sign-in ended.';
export const ELSEWHERE = 'A sign-in to Kiro is running on another device. Finish it there.';

/** One line for a POSIX terminal: the program by its full path (Ferretry's own copy is on no PATH), quoted when it must be. */
export const terminalLine = (program: string, verb: 'login' | 'logout' | 'whoami'): string =>
  `${/^[A-Za-z0-9_@%+=:,./-]+$/u.test(program) ? program : `'${program.replaceAll("'", "'\\''")}'`} ${verb}`;

/** The folder a program stands in. */
export const folderOf = (program: string): string => program.slice(0, program.lastIndexOf('/')) || '/';
