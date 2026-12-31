import { setYamlParser } from 'durian-markdown';
import { readConfigText } from '@ferretry/std/yaml';
import { readReferenceList } from '../../contract/cited-references.ts';

/** A YAML text that is a list: only a list of references is one. */
const IS_LIST = /^(?:\s*(?:#.*)?\n)*\s*- /u;

/**
 * DURIAN'S ONE HOST SETTING: how it reads YAML (`durian-markdown/src/host/yaml.ts`: the browser has no `Bun.YAML`, and Durian ships none). Two
 * things in a message reach it: a ```chart fence and a ```references list. (A leading front matter block would: this app reads none. Every other
 * part has a reader of its own.)
 *
 * A LIST is read by {@link readReferenceList} alone, the reader that also decides whether a text cites it: one pass, flat `key: value` entries,
 * everything else refused. A CHART is read by the repository's bounded reader (`@ferretry/std/yaml`: a size cap, an alias budget, no YAML 1.1
 * tags), under Durian's own caps for text nobody reviewed. Both run in the worker, never on the page. What either refuses is a mistake of that
 * part, which is then shown as the code it is.
 */
function readYaml(text: string): unknown {
  if (IS_LIST.test(text)) return readReferenceList(text);
  const answer = readConfigText(text);
  if (!answer.ok) throw new Error('this is not YAML');
  return answer.read.value;
}

/** Call it once before the first `parse`; calling it again is harmless. */
export function configureDurian(): void {
  setYamlParser(readYaml);
}
