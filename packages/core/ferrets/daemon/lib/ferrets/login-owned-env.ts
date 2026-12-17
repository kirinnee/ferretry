/**
 * What a harness reserves for its LOGIN (`Harness.loginOwnedEnv`, Copilot's provider variables) is the login's value or nothing,
 * whichever source wrote it into the child environment (a launch part, a plugin's pane variable, a shell). Edits `env` in place.
 * Pure over its arguments.
 */
export function reserveForLogin(
  env: Record<string, string>,
  login: Readonly<Record<string, string>>,
  loginOwned: ((name: string) => boolean) | undefined,
): void {
  if (loginOwned === undefined) return;
  for (const name of Object.keys(env).filter(loginOwned)) {
    const own = login[name];
    if (own === undefined) delete env[name];
    else env[name] = own;
  }
}
