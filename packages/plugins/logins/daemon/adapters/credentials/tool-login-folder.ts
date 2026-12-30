/**
 * THE FOLDER OF ONE OWN ACCOUNT: `<credentials root>/<tool>.<login id>`, owner-only, with the file the tool keeps its sign-in in. A
 * login id holds no dot, so the name is nobody else's here. The tool's own program writes the file, through the link the kernel makes of
 * it (`RootsPort.shareCredential` -> `RootHandle.linkCredential`: one file, one named receiver, used once). This adapter makes the folder,
 * lends the file and takes the folder away. It never reads a file in it, and where it is leaves in no answer.
 */
import type { FencedPath, RootHandle, RootsPort } from '@ferretry/kernel/contract';
import type { LentSignIn } from '../../../contract/index.ts';

export type ToolLoginRoot = Pick<
  RootHandle,
  'resolve' | 'lstat' | 'entries' | 'ensurePrivateDirectory' | 'checkPrivateChain' | 'publish' | 'remove'
>;

/**
 * The file each tool keeps its sign-in in, and what must be one for everybody on the account. Kiro (measured on 3.11.1): a database it
 * makes itself out of an empty file, and the lock that keeps two renewals of it apart.
 */
const SIGN_IN_FILES: Readonly<Record<string, { readonly file: string; readonly beside: readonly string[] }>> = {
  kiro: { file: 'data.sqlite3', beside: ['.refresh.lock'] },
};

const PLAIN = /^[a-z0-9][a-z0-9-]*$/u;

export class ToolLoginFolders {
  constructor(
    private readonly root: ToolLoginRoot,
    private readonly roots: Pick<RootsPort, 'shareCredential'>,
  ) {}

  #at(tool: string, id: string, file = ''): FencedPath {
    if (!PLAIN.test(tool) || !PLAIN.test(id)) throw new Error('an own account needs a plain tool and id');
    const at = this.root.resolve(`${tool}.${id}${file === '' ? '' : `/${file}`}`);
    if (!at.ok) throw new Error('the folder of an own account could not be placed');
    return at.value;
  }

  /** An EMPTY folder: what an earlier account of the same name left behind goes first, so nobody starts signed in as somebody else. */
  async make(tool: string, id: string): Promise<void> {
    const at = this.#at(tool, id);
    if ((await this.root.lstat(at)) !== undefined) await this.root.remove(at);
    await this.root.ensurePrivateDirectory(at);
  }

  /**
   * The account's sign-in as the kernel lends it to the tool's own plugin. `undefined`: something in the folder is a link, or a file
   * with a second name (either would spend another account's sign-in without a word), or it could not be read. A folder that is not
   * there yet is made, empty: a copied setup and a file written by hand bring a name only.
   */
  async lend(tool: string, id: string): Promise<LentSignIn | undefined> {
    try {
      const own = SIGN_IN_FILES[tool];
      if (own === undefined) return undefined;
      const at = this.#at(tool, id);
      const seen = await this.root.lstat(at);
      if (seen === undefined) await this.root.ensurePrivateDirectory(at);
      else if (seen.kind !== 'directory') return undefined;
      if (!(await this.root.checkPrivateChain(at)).ok) return undefined;
      const entries = await this.root.entries(at, { strict: true });
      // Its neighbours too: the database's own journal files stand beside it.
      if (entries.some(entry => entry.kind !== 'file' || entry.links !== 1)) return undefined;
      const lend = async (file: string) => {
        if (!entries.some(entry => entry.name === file))
          await this.root.publish(this.#at(tool, id, file), new Uint8Array(), { exclusive: true, mode: 0o600 });
        return await this.roots.shareCredential({ folder: `${tool}.${id}`, file, receiver: tool });
      };
      const files: Record<string, LentSignIn['credential']> = {};
      for (const file of own.beside) files[file] = await lend(file);
      return { credential: await lend(own.file), files };
    } catch {
      return undefined;
    }
  }

  /** Takes exactly this one folder away. `false`: it is still there. A link at its name goes as a link: what it leads to is never touched. */
  async clear(tool: string, id: string): Promise<boolean> {
    try {
      const at = this.#at(tool, id);
      if ((await this.root.lstat(at)) === undefined) return true;
      await this.root.remove(at);
      return (await this.root.lstat(at)) === undefined;
    } catch {
      return false;
    }
  }
}
