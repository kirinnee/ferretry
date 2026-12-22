import { describe, test } from 'bun:test';
import should from 'should';
import {
  acceptsDirectReferenceQuery,
  findReferences,
  formatReference,
  isReferenceLeftBoundary,
  parseReferenceHref,
  parseReferenceToken,
  provenReferences,
  REFERENCE_ARCHIVED_ATTRIBUTE,
  type ReferenceResolvers,
  referenceHref,
  referenceIdentity,
  referenceTitle,
  remarkReferences,
  resolveReference,
  revalidateReference,
} from '../../../src/references/grammar.ts';

interface MdTree {
  type: string;
  value?: string;
  url?: string;
  title?: string;
  data?: { hProperties?: Record<string, string> };
  children?: MdTree[];
}

const paragraph = (value: string): MdTree => ({
  type: 'root',
  children: [{ type: 'paragraph', children: [{ type: 'text', value }] }],
});
const kids = (tree: MdTree): MdTree[] => tree.children?.[0]?.children ?? [];

/** A project list as a proof: `ferretry` is live, `old-name` is an alias of `new-name`, `shelved` is archived. */
const projects: ReferenceResolvers = {
  project: handle => {
    const written = handle.toLowerCase();
    if (written === 'ferretry') return { handle: 'ferretry', archived: false };
    if (written === 'new-name' || written === 'old-name') return { handle: 'new-name', archived: false };
    if (written === 'shelved') return { handle: 'shelved', archived: true };
    return null;
  },
};

const found = (text: string): string[] => findReferences(text).map(match => match.raw);

describe('+project references: the token', () => {
  test('+ferretry parses to a project reference, lower case, and formats back', () => {
    should(parseReferenceToken('+ferretry')).eql({ kind: 'project', handle: 'ferretry' });
    should(parseReferenceToken('+FerRetry')).eql({ kind: 'project', handle: 'ferretry' });
    should(formatReference({ kind: 'project', handle: 'my-project-2' })).equal('+my-project-2');
  });

  test('only a handle is a project reference', () => {
    for (const bad of ['+', '+1', '+9lives', '+-x', '+x-', '+a_b', '+a.b', '+a b', '++x', `+${'a'.repeat(65)}`])
      should(parseReferenceToken(bad)).equal(null);
  });

  test('a handle of 64 characters is accepted', () => {
    const handle = `a${'b'.repeat(62)}c`;
    should(parseReferenceToken(`+${handle}`)).eql({ kind: 'project', handle });
  });
});

describe('+project references: where one is found', () => {
  test('after the same left boundary as every other kind', () => {
    should(found('see +ferretry now')).eql(['+ferretry']);
    should(found('(+ferretry)')).eql(['+ferretry']);
    should(found('"+ferretry"')).eql(['+ferretry']);
    should(found('x=+ferretry')).eql(['+ferretry']);
    should(found('+ferretry first')).eql(['+ferretry']);
  });

  test('C++, a+b, +1, a list marker and +++ stay text', () => {
    should(found('C++ is old')).eql([]);
    should(found('C++compiler')).eql([]);
    should(found('a+b')).eql([]);
    should(found('a+ferretry')).eql([]);
    should(found('+1 and +2')).eql([]);
    should(found('+ item')).eql([]);
    should(found('+++')).eql([]);
    should(found('++ferretry')).eql([]);
    should(found('call +1 555 010 0100')).eql([]);
    should(found('+1-555-010-0100')).eql([]);
  });

  test('the full stop and other sentence marks stay outside', () => {
    should(found('ask +ferretry.')).eql(['+ferretry']);
    should(found('ask +ferretry, then')).eql(['+ferretry']);
    should(found('ask +ferretry: now')).eql(['+ferretry']);
    should(found('was it +ferretry?')).eql(['+ferretry']);
    should(found('ask +my-project.')).eql(['+my-project']);
  });

  test('a dash that ends a word is the sentence’s: no token', () => {
    should(found('+ferretry- is')).eql([]);
  });

  test('a diff line that names a project is a candidate, and only a proof makes it a link', () => {
    should(found('+ferretry added a line')).eql(['+ferretry']);
    const diff = '+  const x = 1;\n+import y from "z";\n-removed\n+return';
    should(found(diff)).eql(['+import', '+return']);
    // …and with a real project list neither is a link.
    should(provenReferences(diff, projects)).eql([]);
  });

  test('a backslash keeps the token as written', () => {
    const tree = paragraph('write \\+ferretry to name a project');
    remarkReferences({ resolvers: projects })(tree);
    should(kids(tree).some(node => node.type === 'link')).equal(false);
  });
});

describe('+project references: proof before link', () => {
  test('unproved, the text is left exactly as written', () => {
    const tree = paragraph('Ask +ferretry about it.');
    remarkReferences({ resolvers: {} })(tree);
    should(kids(tree)).eql([{ type: 'text', value: 'Ask +ferretry about it.' }]);
  });

  test('an unknown or deleted project stays plain text', () => {
    const tree = paragraph('Ask +gone about it.');
    remarkReferences({ resolvers: projects })(tree);
    should(kids(tree)).eql([{ type: 'text', value: 'Ask +gone about it.' }]);
  });

  test('a proved project becomes a link carrying only the handle, with the text as written', () => {
    const tree = paragraph('Ask +FERRETRY.');
    remarkReferences({ resolvers: projects })(tree);
    const [before, link, after] = kids(tree);
    should(before).eql({ type: 'text', value: 'Ask ' });
    should(link?.type).equal('link');
    should(link?.children).eql([{ type: 'text', value: '+FERRETRY' }]);
    should(link?.url).equal('#fy-reference?kind=project&handle=ferretry');
    should(link?.data?.hProperties?.['data-fy-reference']).equal('project:ferretry');
    should(after).eql({ type: 'text', value: '.' });
  });

  test('an old alias links to the project’s current handle while the text stays as written', () => {
    const [match] = findReferences('open +old-name');
    const resolved = resolveReference(match!.reference, projects);
    should(resolved).eql({ kind: 'project', handle: 'new-name', archived: false });
    should(referenceHref(resolved!)).equal('#fy-reference?kind=project&handle=new-name');
  });

  test('an archived project links and says so', () => {
    const tree = paragraph('See +shelved');
    remarkReferences({ resolvers: projects })(tree);
    const link = kids(tree)[1];
    should(link?.type).equal('link');
    should(link?.title).equal('Open project +shelved (archived)');
    should(link?.data?.hProperties).have.property(REFERENCE_ARCHIVED_ATTRIBUTE);
  });

  test('the address round-trips and refuses anything embellished', () => {
    const href = referenceHref({ kind: 'project', handle: 'ferretry', archived: false });
    should(parseReferenceHref(href)).eql({ kind: 'project', handle: 'ferretry', archived: false });
    should(parseReferenceHref(`${href}&name=Evil`)).equal(null);
    should(parseReferenceHref('#fy-reference?kind=project&handle=Not%20A%20Handle')).equal(null);
    should(parseReferenceHref('#fy-reference?kind=project&handle=<script>')).equal(null);
    should(() => referenceHref({ kind: 'project', handle: '"><b>', archived: false })).throw();
  });

  test('a resolver that answers something that is not a handle proves nothing', () => {
    const lying: ReferenceResolvers = { project: () => ({ handle: 'Has A Space', archived: false }) };
    should(resolveReference({ kind: 'project', handle: 'x' }, lying)).equal(null);
  });

  test('re-proving at the click: gone, or now another project’s handle, is not a match', () => {
    const target = { kind: 'project', handle: 'ferretry', archived: false } as const;
    should(revalidateReference(target, projects)).eql(target);
    should(revalidateReference(target, { project: () => null })).equal(null);
    should(revalidateReference(target, { project: () => ({ handle: 'other', archived: false }) })).equal(null);
    should(revalidateReference(target, {})).equal(null);
  });

  test('a throwing resolver proves nothing', () => {
    const throwing: ReferenceResolvers = {
      project: () => {
        throw new Error('boom');
      },
    };
    should(resolveReference({ kind: 'project', handle: 'x' }, throwing)).equal(null);
  });

  test('identity and title never carry a name', () => {
    const target = { kind: 'project', handle: 'ferretry', archived: false } as const;
    should(referenceIdentity(target)).equal('project:ferretry');
    should(referenceTitle(target)).equal('Open project +ferretry');
  });
});

describe('+project references: the composer asks the grammar', () => {
  test('the picker opens only where a handle could start, after the grammar’s own boundary', () => {
    should(acceptsDirectReferenceQuery('+', 'f')).equal(true);
    should(acceptsDirectReferenceQuery('+', 'my-pro')).equal(true);
    should(acceptsDirectReferenceQuery('+', '1')).equal(false);
    should(acceptsDirectReferenceQuery('+', '-')).equal(false);
    should(isReferenceLeftBoundary('+')).equal(false);
    should(isReferenceLeftBoundary(' ')).equal(true);
  });
});
