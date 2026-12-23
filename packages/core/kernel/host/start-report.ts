/** What a started daemon says on stderr: each failed start check, then the line a person or a script waits for. */
export interface StartedHost {
  readonly identity: { readonly fingerprint: string };
  doctor(): Promise<readonly { readonly state: string; readonly detail: string }[]>;
}

/**
 * Never rejects: a stop asked for while the checks run closes what they read, and an error thrown out of here would end the
 * process in the middle of that stop (and of the save it waits for).
 */
export async function reportStart(host: StartedHost, version: string, write: (line: string) => void): Promise<void> {
  const lines = await host.doctor().catch((error: unknown) => [
    {
      state: 'fail',
      detail: `the start checks did not finish: ${error instanceof Error ? error.message : 'unknown error'}`,
    },
  ]);
  for (const line of lines) if (line.state === 'fail') write(`fyd: ${line.detail}\n`);
  write(`fyd ${version} ready (${host.identity.fingerprint.slice(0, 12)})\n`);
}
