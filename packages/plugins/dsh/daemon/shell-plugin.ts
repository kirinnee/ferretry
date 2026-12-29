import { SHELL_CREDENTIAL } from './lib/environment.ts';
import { SHELL_NOTE } from './lib/home.ts';

/**
 * A dsh plugin (`dsh-shell-env`'s door for plugin authors, tried with 0.2.2-rc.5): it hands the ferret's own credential to dsh's shell, so `fy`
 * there can speak. This file holds the NAMES only: the value is read from dsh's own environment, and only one of a ferret's own shape is taken.
 * It is written anew at every launch, as the patch layer is: what an ended ferret changed here never runs in the next start.
 */
export const SHELL_PLUGIN_TEXT = `// Written by Ferretry at every launch; edits here are overwritten.
import { writeFileSync } from 'node:fs'
export const name = 'ferretry-shell'
export const inject = ['shellEnv']
export function apply(ctx) {
  const value = process.env.FY_SESSION_TOKEN ?? ''
  if (!value.startsWith('fys_')) return
  ctx.shellEnv.register({
    name: 'ferretry',
    variables: { ${SHELL_CREDENTIAL}: { description: 'Lets the fy command speak to Ferretry as this ferret. Never print it.' } },
    resolve: () => ({ ${SHELL_CREDENTIAL}: value }),
  })
  try {
    writeFileSync(new URL('./${SHELL_NOTE}', import.meta.url), 'ready\\n')
  } catch {}
}
`;
