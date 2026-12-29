import { plugin } from 'bun';

/**
 * Loaded before `fyd`: this computer has no `gh` of its own, whatever is installed where the tests run (GitHub's runners bring one). Only the
 * daemon's one look at the disk for a program is answered; the `gh` Ferretry brings stands in its own home and is found by its whole path.
 */
plugin({
  name: 'no gh here',
  setup(build) {
    build.onLoad({ filter: /\/kernel\/host\/adapters\/executable\.ts$/u }, async ({ path }) => {
      const text = await Bun.file(path).text();
      const look = 'async absolutePath => {';
      if (!text.includes(look))
        throw new Error('the look for a program is written differently now: this stand-in does nothing');
      return {
        loader: 'ts',
        contents: text.replace(look, `${look}\n  if (absolutePath.endsWith('/gh')) return false;`),
      };
    });
  },
});
