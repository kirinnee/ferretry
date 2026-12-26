/**
 * The entry the H1 bundle assertion builds (`packages/app/tests/integration/durian-bundle.test.ts`): the pieces of the
 * hypermedia renderer that the seam must keep in order, imported the way the real renderer imports them — the parser, the strict
 * React entry, the list of references and the stylesheet. Handing them to a global is what stops the bundler dropping any of it (an app
 * build keeps no entry exports).
 */
import { parse, setYamlParser, VERSION } from 'durian-markdown';
import { ReferencesPart } from 'durian-markdown/react/parts';
import { DhDocument } from 'durian-markdown/react/strict';
import 'durian-markdown/styles.css';

Object.assign(globalThis, {
  hypermediaBundle: { DhDocument, parse, ReferencesPart, setYamlParser, VERSION },
});
