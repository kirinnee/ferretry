import { nixLine } from '@ferretry/std';
import { classifyOwnInstall } from '../update/install-facts.ts';
import { homeRefusal } from './state-home-marker.ts';

/** How this program was installed, as the updates plugin's classifier says (read through the one install-facts adapter). */
type InstallMethod = Awaited<ReturnType<typeof classifyOwnInstall>>;

/**
 * The Ferretry 4 release a person goes back to: the newest one. A newer 4.x is named here AND on the page below and the release's own
 * page (a row holds the three together), or whoever goes back lands on a version without its repairs.
 */
const FOUR_RELEASE = 'v4.298.1';

/**
 * The page that walks a person from 4 to 5 on purpose (the same order, the same words). Part E writes it; this is its address.
 */
export const FOUR_TO_FIVE_PAGE = 'https://github.com/kirinnee/ferretry/blob/main/docs/migration/v4-to-v5-prompt.md';

/** One argument for a POSIX shell: single quotes, a single quote inside becomes '\''. */
function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * The release installer of Ferretry 4 is Bash (`set -o pipefail`, `[[`): under `sh` (dash) it stops before it installs anything. It
 * installs to ~/.local/bin unless BIN_DIR names another folder, so a program that lives elsewhere is put back THERE.
 */
function scriptLine(directory: string | undefined, defaultBinDirectory: string): string {
  const where = directory === undefined || directory === defaultBinDirectory ? '' : ` BIN_DIR=${shellQuote(directory)}`;
  return `curl -fsSL https://github.com/kirinnee/ferretry/releases/download/${FOUR_RELEASE}/install.sh | VERSION=${FOUR_RELEASE}${where} bash`;
}

const ARCH_OF_THIS_MACHINE = '$(case "$(uname -m)" in aarch64 | arm64) echo arm64 ;; *) echo amd64 ;; esac)';

/**
 * The STEPS to put Ferretry 4 back, for the way THIS program was installed, in order, commands only (a remark never stands on a
 * command line: see `wayBackNote`). They are shown as ONE line joined by ` && ` (`wayBackLine`): a command that asks for anything
 * (sudo's password, apt's question, the installer's own) eats the next pasted line. A method that cannot be placed gets the release
 * script, which works over any of them.
 */
export function wayBackLines(method: InstallMethod, defaultBinDirectory = '', binary = 'fy'): readonly string[] {
  switch (method.kind) {
    case 'homebrew':
      return [`brew uninstall --cask ${method.cask}`, 'brew install --cask kirinnee/ferretry/ferretry@4'];
    case 'nix-profile':
      return [
        nixLine(`profile remove ${method.element}`),
        nixLine(`profile install github:kirinnee/ferretry/${FOUR_RELEASE}`),
      ];
    case 'nix-shell':
      // `nix shell` alone opens a NEW shell and the next pasted line would wait outside it: the restart goes inside, as one command.
      return [nixLine(`shell github:kirinnee/ferretry/${FOUR_RELEASE} --command ${binary} daemon restart`)];
    case 'nix-module':
      return [];
    case 'system-package': {
      const base = `https://github.com/kirinnee/ferretry/releases/download/${FOUR_RELEASE}/fy_${FOUR_RELEASE.slice(1)}_linux_`;
      return method.manager === 'apt'
        ? [
            `curl -fsSLO ${base}$(dpkg --print-architecture).deb`,
            `sudo apt install -y --allow-downgrades ./fy_${FOUR_RELEASE.slice(1)}_linux_$(dpkg --print-architecture).deb`,
          ]
        : [`sudo rpm -Uvh --oldpackage ${base}${ARCH_OF_THIS_MACHINE}.rpm`];
    }
    case 'standalone':
      return [scriptLine(method.directory, defaultBinDirectory)];
    case 'unknown':
      return [scriptLine(undefined, defaultBinDirectory)];
  }
}

/**
 * The way back as the ONE line a person pastes: the steps joined by ` && `, ending in `<binary> daemon restart` (which installing 4 again
 * needs). A `nix shell` step already ends in that restart, inside the shell it opens, so nothing is added there.
 */
export function wayBackLine(method: InstallMethod, defaultBinDirectory = '', binary = 'fy'): string {
  const steps = wayBackLines(method, defaultBinDirectory, binary);
  return (method.kind === 'nix-shell' ? steps : [...steps, `${binary} daemon restart`]).join(' && ');
}

/** A remark that belongs before the commands (no indent, never inside the pasted block), or `undefined`. */
export function wayBackNote(method: InstallMethod): string | undefined {
  switch (method.kind) {
    case 'nix-profile':
      return (
        'If the Ferretry 5 upgrade was the last change to your nix profile, ' +
        `\`${nixLine('profile rollback')}\`` +
        ' is shorter; otherwise:'
      );
    case 'nix-module':
      return `Point the flake input at github:kirinnee/ferretry/${FOUR_RELEASE}, switch again, then:`;
    default:
      return undefined;
  }
}

/** The whole answer: the kernel's sentence, then the way back, then the page. The way back is ONE pasteable line. */
export function foreignHomeAnswer(
  sentence: string,
  method: InstallMethod,
  binary: string,
  isFour = true,
  defaultBinDirectory = '',
): string {
  // A folder without layout-version is not Ferretry 4's (a 5.0 folder that lost its home.json, or somebody's own): no way back to 4.
  if (!isFour) return [sentence, '', `To move to Ferretry 5 on purpose, follow ${FOUR_TO_FIVE_PAGE}`].join('\n');
  const note = wayBackNote(method);
  return [
    sentence,
    '',
    'To go back to Ferretry 4 (nothing in the folder was changed):',
    ...(note === undefined ? [] : [note]),
    `  ${wayBackLine(method, defaultBinDirectory, binary)}`,
    `If you already ran \`${binary} daemon uninstall\`, end that line with \`${binary} daemon install\` instead of \`${binary} daemon restart\`.`,
    '',
    `To move to Ferretry 5 on purpose, follow ${FOUR_TO_FIVE_PAGE}`,
  ].join('\n');
}

export interface ForeignHomeInputs {
  readonly home: string;
  readonly selfPath: string;
  readonly product: string;
  readonly userHome: string;
  readonly binary: string;
  readonly platform?: string;
}

/**
 * Why this program may not work with `home`, or `undefined` when it may: the home is there and the kernel's own
 * `decideHome` refuses it (one rule, one sentence: `homeRefusal`). One stat and one small read for an ordinary home.
 */
export async function foreignHomeAnswerFor(inputs: ForeignHomeInputs): Promise<string | undefined> {
  const refusal = await homeRefusal(inputs.home);
  if (refusal === undefined) return undefined;
  const method = await classifyOwnInstall(
    { product: inputs.product, homeDirectory: inputs.userHome, platform: inputs.platform ?? process.platform },
    inputs.selfPath,
  );
  return foreignHomeAnswer(refusal.sentence, method, inputs.binary, refusal.isFour, `${inputs.userHome}/.local/bin`);
}
