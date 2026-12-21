/** A real private folder with a short path, standing in for a plugin's `downloads` root (the kernel's test roots are in memory). */
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { RunFolder } from '../../contract/ssh-agents.ts';

export function tmpRunFolder(): RunFolder & { destroy(): void } {
  const path = mkdtempSync(`${tmpdir()}/b4-`);
  chmodSync(path, 0o700);
  return {
    path,
    isPrivate: async () => (lstatSync(path).mode & 0o077) === 0,
    remove: async name => {
      rmSync(`${path}/${name}`, { recursive: true, force: true });
    },
    publish: async (name, text, mode) => {
      const temporary = `${path}/.${name}.new`;
      writeFileSync(temporary, text, { mode });
      chmodSync(temporary, mode);
      renameSync(temporary, `${path}/${name}`);
    },
    emptyDirectory: async (name, mode) => {
      const folder = `${path}/${name}`;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      chmodSync(folder, 0o700);
      for (const entry of readdirSync(folder)) rmSync(`${folder}/${entry}`, { recursive: true, force: true });
      chmodSync(folder, mode);
    },
    destroy: () => rmSync(path, { recursive: true, force: true }),
  };
}

/** A test locator: the program names as they are (the supervisor's real one answers an absolute path). */
export const bareNames = async (name: 'ssh-agent' | 'ssh-add'): Promise<string> => name;
