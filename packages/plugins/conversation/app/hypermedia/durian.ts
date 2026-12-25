import { setYamlParser } from 'durian-markdown';
import { readReferenceList } from '../../contract/cited-references.ts';

/**
 * DURIAN'S ONE HOST SETTING: the only YAML read in a message is a list of references (r12 H8 fix, lead decision on size).
 *
 * Durian reads YAML through a parser the host gives it (`durian-markdown/src/host/yaml.ts`: the browser has no `Bun.YAML`,
 * and Durian ships none). Measured on the pinned release, the only things in a message that reach it are a leading front
 * matter block (this app reads none: `frontMatter: false`), a ```chart fence's data (every chart fence is held as code before Durian
 * reads it, `held-fences.tsx`) and a ```references list. The alignment, tier list, animation, terminal, file tree, editor, tabs, accordion
 * and mermaid parts have readers of their own. So no part we draw needs a whole YAML parser, and the repository's bounded reader
 * (`@ferretry/std/yaml`: a size cap, an alias budget, no YAML 1.1 tags) was ~29 KB gzip of every first load for a call nothing
 * makes.
 *
 * The parser Durian is given reads ONE SHAPE, a list of flat `key: value` entries (`readReferenceList`, one pass, no anchors, tags or
 * nesting), and REFUSES everything else: if an upstream release (or an author) ever reaches it with more, the throw becomes a problem
 * on that part, which is not drawn from it.
 *
 * Call it once before the first `parse`; calling it again is harmless.
 */
export function configureDurian(): void {
  setYamlParser(readReferenceList);
}
