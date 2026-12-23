/**
 * A Bun preload that makes `fy` a build with another contract hash for ONE package: it rewrites that package's compiled
 * hash in the generated slim registry as the file is loaded, and changes nothing else. `FY_TEST_BUILD=<id>=<hash>` names it.
 * The CLI of that build is then the real program, its guard judging against the hash a daemon of that build reports.
 */
import { plugin } from 'bun';

const [id, hash] = (process.env.FY_TEST_BUILD ?? '').split('=');
if (id !== undefined && id !== '' && hash !== undefined && hash !== '')
  plugin({
    name: 'another-build',
    setup(build) {
      build.onLoad({ filter: /generated[\\/]slim\.ts$/ }, async ({ path }) => ({
        contents: (await Bun.file(path).text()).replace(new RegExp(`("${id}": ")[0-9a-f]+(")`, 'u'), `$1${hash}$2`),
        loader: 'ts',
      }));
    },
  });
