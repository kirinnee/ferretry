import {
  type SpokenLanguage,
  TINY_FINDER,
  TINY_PACKS,
  type TinyLanguage,
  type TinyPack,
  tinyPackFor,
} from '../../../contract/index.ts';
import type { EngineFile } from '../engine/catalog.ts';

/**
 * TINYASR ON THE MACHINE (contract/tiny.ts). Its models are fetched by Install, pinned like every other. ITS LIBRARY IS OURS: built from the
 * pinned source by `native/tinyasr/build.sh`, one per release target, carried inside the daemon's own program and written into the engine's
 * folder, where each load looks at its SHA-256 and opens exactly that file. A platform with no row here has no TinyASR.
 */
export interface TinyTarget {
  /** `<platform>-<arch>` as Node spells them. */
  readonly key: string;
  /** Its file under `native/tinyasr/`. */
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

/** The files `native/tinyasr/build.sh` makes: `scripts/ci/tinyasr-again.sh` builds them again at GitHub and wants these bytes. */
export const TINY_TARGETS: readonly TinyTarget[] = [
  {
    key: 'linux-x64',
    file: 'linux-x64/libtinyasr.so',
    bytes: 1_471_480,
    sha256: '3265851f838c66f2a8a004793f4ca9ee6fc95ec02ef37572261c2e5b89a3582c',
  },
  {
    key: 'linux-arm64',
    file: 'linux-arm64/libtinyasr.so',
    bytes: 1_062_768,
    sha256: '2f289dec1412014ef2db34779f070629c5c34717ac81e4486750235e47b337f3',
  },
  {
    key: 'darwin-arm64',
    file: 'darwin-arm64/libtinyasr.dylib',
    bytes: 1_015_072,
    sha256: '8d4280a51efdd7d5849d1572b3893e04aa02feadd73be179c53e3357557c88b7',
  },
];

/** The built library of a machine, or `undefined` when we build none for it. */
export function tinyTargetFor(platform: string, arch: string): TinyTarget | undefined {
  return TINY_TARGETS.find(candidate => candidate.key === `${platform}-${arch}`);
}

const LIBRARY_LABEL = 'TinyASR program';
/** The library as a file of the engine's folder. It has no address: it comes out of the daemon's own program. */
export const tinyLibraryFile = (target: Pick<TinyTarget, 'file' | 'bytes' | 'sha256'>): EngineFile => ({
  role: target.file.slice(target.file.lastIndexOf('/') + 1),
  label: LIBRARY_LABEL,
  url: '',
  bytes: target.bytes,
  sha256: target.sha256,
});

const fileOf = (pack: TinyPack): EngineFile => ({
  role: `tiny-${pack.id}.tzf.gz`,
  label: 'TinyASR speech model',
  url: pack.url,
  bytes: pack.bytes,
  sha256: pack.sha256,
});

/** What Install fetches from the maker: every model file by its pack, and the voice finder each of them needs. */
export interface TinyModelFiles {
  readonly packs: Readonly<Record<string, EngineFile>>;
  readonly finder: EngineFile;
}
export const TINY_FILES: TinyModelFiles = {
  packs: Object.fromEntries(TINY_PACKS.map(pack => [pack.id, fileOf(pack)])),
  finder: { role: 'tiny-silero.onnx.gz', label: 'TinyASR voice finder', ...TINY_FINDER },
};

/** The language to tell TinyASR: what the caller speaks, English when it does not say (an older page), `undefined` when TinyASR lacks it. */
export const tinyLanguage = (language: SpokenLanguage): TinyLanguage | undefined =>
  language === 'other' ? undefined : (language ?? 'en');

/** The pack that hears a caller, or `undefined` when none does. */
export function tinyPackOf(language: SpokenLanguage): TinyPack | undefined {
  const spoken = tinyLanguage(language);
  return spoken === undefined ? undefined : tinyPackFor(spoken);
}

const LANGUAGE_NAMES: Record<TinyLanguage, string> = {
  en: 'English',
  ru: 'Russian',
  uk: 'Ukrainian',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  fr: 'French',
  de: 'German',
};
export const tinyLabel = (pack: TinyPack): string =>
  `TinyASR (${pack.languages.map(language => LANGUAGE_NAMES[language]).join(', ')}) with Silero voice detection`;

/** What TinyASR needs from the machine. */
export interface TinyParts {
  /** This machine's library, or `undefined` when we build none for it. */
  readonly library: EngineFile | undefined;
  /** Whether a machine whose person never chose takes it (`Install`, and the order the engines are used in). Off: it is a choice like the others. */
  readonly byDefault: boolean;
  /** The pinned models; injected so a suite can use small ones. */
  readonly models?: TinyModelFiles;
  /** The library's bytes out of the daemon's own program. */
  readonly read: () => AsyncIterable<Uint8Array>;
  /** Read at each load, so a change of the machine's limits is taken up without a restart. */
  readonly threads: () => number;
}

/** More threads than this make the maker's program no faster on what a turn is long. */
const MAX_THREADS = 2;
export const tinyThreads = (native: number): number => Math.max(1, Math.min(MAX_THREADS, native));
