import { classifyOwnInstall } from '../update/install-facts.ts';
import { homeRefusal } from './state-home-marker.ts';

/** How this program was installed, as the updates plugin's classifier says (read through the one install-facts adapter). */
type InstallMethod = Awaited<ReturnType<typeof classifyOwnInstall>>;

/** The Ferretry 4 release a person goes back to: the last one that has the guard and ships the way back. */
const FOUR_RELEASE = 'v4.297.4';

/**
 * The page that walks a person from 4 to 5 on purpose (the same order, the same words). Part E writes it; this is its address.
 */
export const FOUR_TO_FIVE_PAGE = 'https://github.com/kirinnee/ferretry/blob/main/docs/migration/v4-to-v5-prompt.md';

const SCRIPT_LINE = `curl -fsSL https://github.com/kirinnee/ferretry/releases/download/${FOUR_RELEASE}/install.sh | VERSION=${FOUR_RELEASE} bash`;

const ARCH_OF_THIS_MACHINE = '$(case "$(uname -m)" in aarch64 | arm64) echo arm64 ;; *) echo amd64 ;; esac)';

/**
 * How to put Ferretry 4 back, for the way THIS program was installed: COMMANDS only, one per line, in order, so a person can paste the
 * whole block. A remark never stands on a command line (see `wayBackNote`). A method that cannot be placed gets the release
 * script, which works over any of them.
 */
export function wayBackLines(method: InstallMethod): readonly string[] {
  switch (method.kind) {
    case 'homebrew':
      return [`brew uninstall --cask ${method.cask}`, 'brew install --cask kirinnee/ferretry/ferretry@4'];
    case 'nix-profile':
      return [`nix profile remove ${method.element}`, `nix profile install github:kirinnee/ferretry/${FOUR_RELEASE}`];
    case 'nix-shell':
      return [`nix shell github:kirinnee/ferretry/${FOUR_RELEASE}`];
    case 'nix-module':
      return [];
    case 'system-package': {
      const base = `https://github.com/kirinnee/ferretry/releases/download/${FOUR_RELEASE}/fy_${FOUR_RELEASE.slice(1)}_linux_`;
      return method.manager === 'apt'
        ? [
            `curl -fsSLO ${base}$(dpkg --print-architecture).deb`,
            `sudo apt install --allow-downgrades ./fy_${FOUR_RELEASE.slice(1)}_linux_$(dpkg --print-architecture).deb`,
          ]
        : [`sudo rpm -Uvh --oldpackage ${base}${ARCH_OF_THIS_MACHINE}.rpm`];
    }
    case 'standalone':
    case 'unknown':
      return [SCRIPT_LINE];
  }
}

/** A remark that belongs before the commands (no indent, never inside the pasted block), or `undefined`. */
export function wayBackNote(method: InstallMethod): string | undefined {
  switch (method.kind) {
    case 'nix-profile':
      return 'If the Ferretry 5 upgrade was the last change to your nix profile, `nix profile rollback` is shorter; otherwise:';
    case 'nix-module':
      return `Point the flake input at github:kirinnee/ferretry/${FOUR_RELEASE}, switch again, then:`;
    default:
      return undefined;
  }
}

/** The whole answer: the kernel's sentence, then the way back, then the page. `restart` ends the block, as installing 4 again needs it. */
export function foreignHomeAnswer(sentence: string, method: InstallMethod, binary: string, isFour = true): string {
  // A folder without layout-version is not Ferretry 4's (a 5.0 folder that lost its home.json, or somebody's own): no way back to 4.
  if (!isFour) return [sentence, '', `To move to Ferretry 5 on purpose, follow ${FOUR_TO_FIVE_PAGE}`].join('\n');
  const note = wayBackNote(method);
  return [
    sentence,
    '',
    'To go back to Ferretry 4 (nothing in the folder was changed):',
    ...(note === undefined ? [] : [note]),
    ...wayBackLines(method).map(line => `  ${line}`),
    `  ${binary} daemon restart`,
    `If you already ran \`${binary} daemon uninstall\`, run \`${binary} daemon install\` instead of the last line.`,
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
  return foreignHomeAnswer(refusal.sentence, method, inputs.binary, refusal.isFour);
}
