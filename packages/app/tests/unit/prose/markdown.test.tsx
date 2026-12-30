import { describe, test } from 'bun:test';
import { ShellContext } from '../../../src/shell/context.tsx';
import type { ReactTestInstance } from 'react-test-renderer';
import should from 'should';
import {
  type AgendaId,
  type ResolvedReference,
  type ResolvedSurfaceReference,
  referenceHref,
  referenceIdentity,
} from '../../../src/references/grammar.ts';
import { LocationChip } from '../../../src/shared/location-chip.tsx';
import { ScreenHrefProvider } from '../../../src/router/screen-href.ts';
import { render as mountTree, runAsync } from '../../../src/testing/react.ts';

/** A host with the chat screen at `/d/<daemon>/session/<id>`, so a proved agent reference has a destination. */
const render = (element: Parameters<typeof mountTree>[0]) =>
  mountTree(
    <ScreenHrefProvider
      href={(daemon, plugin, screen, params) =>
        plugin === 'conversation' && screen === 'chat' ? `/d/${daemon}/session/${params?.ferret ?? ''}` : undefined
      }
    >
      {element}
    </ScreenHrefProvider>,
  );
import { locationFenceBody, Markdown, referenceHasTrustedOrigin } from '../../../src/prose/markdown.tsx';

type DaemonId = string;

/**
 * Rendered, not grepped: every assertion here goes through the real
 * react-markdown pipeline (remark-gfm → remarkTableLabels → remarkReferences) and
 * inspects the elements it produced.
 */

const daemonA = 'daemon-a';
const daemonB = 'daemon-b';

const agentResolver =
  (daemonId: DaemonId, sessionId = 's1') =>
  () => ({ daemonId, sessionId, name: 'zelda' });

/** A click a real primary-button press would produce. */
const primaryClick = (currentTarget: unknown = null) => {
  let prevented = false;
  return {
    button: 0,
    currentTarget,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
  };
};

const anchorsOf = (root: ReactTestInstance): ReactTestInstance[] => root.findAllByType('a');

const textOf = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : textOf(child as ReactTestInstance))).join('');
describe('Markdown prose', () => {
  test('should keep headings as headings unless the surface demotes them to bold body text', () => {
    // Act
    const chat = render(<Markdown text={'## Plan\n\nbody'} />);
    const card = render(<Markdown demoteHeadings text={'## Plan\n\nbody'} />);

    // Assert
    should(chat.root.findAllByType('h2')).have.length(1);
    should(card.root.findAllByType('h2')).have.length(0);
    const [line] = card.root.findAll(node => node.props['data-demoted-heading'] !== undefined);
    should(line?.type).equal('p');
    should(line?.findAllByType('strong')).have.length(1);
  });

  test('should open an external link in a new tab without leaking the referrer', () => {
    // Act
    const tree = render(<Markdown text="[docs](https://example.test/docs)" />);

    // Assert
    const anchor = anchorsOf(tree.root)[0];
    should(anchor?.props.href).equal('https://example.test/docs');
    should(anchor?.props.target).equal('_blank');
    should(anchor?.props.rel).equal('noopener noreferrer');
  });

  test('should draw a page of a paired computer of this app as a same-frame anchor, so a press stays in the app; nothing else of the kind', () => {
    // Act
    const shell = {
      runtime: { daemons: { get: (id: string) => (id === 'fy_daemon_x' ? { id } : undefined) } },
    } as never;
    const own = render(
      <ShellContext.Provider value={shell}>
        <Markdown text="[Settings › Warden](/d/fy_daemon_x/settings/warden)" />
      </ShellContext.Provider>,
    );
    const others = render(
      <ShellContext.Provider value={shell}>
        <Markdown text="[a](//evil.test/d/fy_daemon_x/y) [b](https://example.test/d/fy_daemon_x/y) [c](/d/fy_daemon_x/../../pair) [d](/d/other/settings) [e](/docs/readme)" />
      </ShellContext.Provider>,
    );

    // Assert
    const [anchor] = anchorsOf(own.root);
    should(anchor?.props.href).equal('/d/fy_daemon_x/settings/warden');
    should(anchor?.props.target).be.undefined();
    should(anchor?.props.rel).be.undefined();
    should(anchorsOf(others.root).map(each => each.props.target)).eql([
      '_blank',
      '_blank',
      '_blank',
      '_blank',
      '_blank',
    ]);
  });
});

describe('Markdown code fences', () => {
  test('should hand an unknown fence language back as escaped text', () => {
    // Act
    const tree = render(<Markdown text={'```notalanguage\n<img src=x>\n```'} />);

    // Assert
    const code = tree.root.findAllByType('code')[0];
    should(code?.props.dangerouslySetInnerHTML).be.undefined();
    should(textOf(code as ReactTestInstance)).containEql('<img src=x>');
  });

  test('should leave inline code as escaped text', () => {
    // Act
    const tree = render(<Markdown text="use `<script>` carefully" />);

    // Assert
    const code = tree.root.findAllByType('code')[0];
    should(code?.props.dangerouslySetInnerHTML).be.undefined();
    should(textOf(code as ReactTestInstance)).equal('<script>');
  });

  test('should render an empty fence as empty, never as the word undefined', () => {
    // Act — a fence with no body gives the renderer a code element with no text child at all.
    const known = render(<Markdown text={'```ts\n```'} />);
    const unknown = render(<Markdown text={'```\n```'} />);

    // Assert
    const highlighted = known.root.findAllByType('code')[0];
    should(highlighted?.props.className).equal('hljs language-ts');
    should(String(highlighted?.props.dangerouslySetInnerHTML.__html)).not.containEql('undefined');
    should(textOf(highlighted as ReactTestInstance)).equal('');
    should(textOf(unknown.root.findAllByType('code')[0] as ReactTestInstance)).equal('');
  });
});

describe('Markdown references', () => {
  test('should leave a reference-shaped token as prose when nothing proves it', () => {
    // Act
    const tree = render(<Markdown text="ping :zelda about &F12 and ^A3" />);

    // Assert
    should(anchorsOf(tree.root)).be.empty();
  });

  test('should link a proved agent reference to its own daemon session path', () => {
    // Act
    const tree = render(
      <Markdown agentReferenceResolver={agentResolver(daemonA)} onNavigate={() => undefined} text="ping :zelda" />,
    );

    // Assert
    const anchor = anchorsOf(tree.root)[0];
    should(anchor?.props.href).equal('/d/daemon-a/session/s1');
    should(anchor?.props['data-fy-reference']).equal('agent:daemon-a:s1');
  });

  test('should navigate an agent reference into the daemon it was proved against', () => {
    // Arrange
    const visited: string[] = [];
    const tree = render(
      <Markdown
        agentReferenceResolver={agentResolver(daemonB)}
        onNavigate={to => visited.push(to)}
        text="ping :zelda"
      />,
    );

    // Act
    anchorsOf(tree.root)[0]?.props.onClick(primaryClick());

    // Assert
    should(visited).deepEqual(['/d/daemon-b/session/s1']);
  });

  test('should hand a proved task reference to its opener and never navigate', () => {
    // Arrange
    const opened: string[] = [];
    const tree = render(
      <Markdown onTaskOpen={id => opened.push(id)} taskReferenceResolver={() => true} text="see &F12" />,
    );

    // Act
    const anchor = anchorsOf(tree.root)[0];
    anchor?.props.onClick(primaryClick());

    // Assert
    should(anchor?.props.href).equal('#fy-reference?kind=task&id=F12');
    should(opened).deepEqual(['F12']);
  });

  test('should give a proved task link the address its surface names, so a new tab opens the task', () => {
    // Arrange
    const opened: string[] = [];
    const tree = render(
      <Markdown
        onTaskOpen={id => opened.push(id)}
        taskHref={id => (id === 'F12' ? '/d/d1/board/F12' : undefined)}
        taskReferenceResolver={() => true}
        text="see &F12 and &F13"
      />,
    );

    // Act
    const anchors = anchorsOf(tree.root);
    anchors[0]?.props.onClick(primaryClick());

    // Assert: a real address; a task the surface names none for keeps the envelope; a plain click still opens it.
    should(anchors[0]?.props.href).equal('/d/d1/board/F12');
    should(anchors[1]?.props.href).equal('#fy-reference?kind=task&id=F13');
    should(opened).deepEqual(['F12']);
  });

  test('should hand a proved agenda reference to its opener', () => {
    // Arrange
    const opened: AgendaId[] = [];
    const tree = render(
      <Markdown agendaReferenceResolver={() => true} onAgendaOpen={id => opened.push(id)} text="see ^A3" />,
    );

    // Act
    anchorsOf(tree.root)[0]?.props.onClick(primaryClick());

    // Assert
    should(opened).deepEqual(['A3']);
  });

  test('should draw a proved topic with its mark and hand it to its own opener, at the topic’s address', () => {
    const opened: AgendaId[] = [];
    const tree = render(
      <Markdown
        onTopicOpen={id => opened.push(id as AgendaId)}
        text="see #T12"
        topicHref={id => `/d/d1/ferrets/zoe/chat?topic=${id}`}
        topicReferenceResolver={id => id === 'A12'}
      />,
    );
    const [link] = anchorsOf(tree.root);
    should(link?.props.href).equal('/d/d1/ferrets/zoe/chat?topic=A12');
    should(link?.findAll(each => each.props['data-reference-mark'] === 'topic').length).be.above(0);
    link?.props.onClick(primaryClick());
    should(opened).deepEqual(['A12']);
    // Not a topic here, or topics are off (nobody proves it): the words stay words.
    should(anchorsOf(render(<Markdown onTopicOpen={() => undefined} text="see #T12" />).root)).have.length(0);
  });

  test('should draw a proved loop with its mark and hand it to its own opener, at the loop’s page', () => {
    const opened: string[] = [];
    const tree = render(
      <Markdown
        loopHref={id => `/d/d1/loop/${id}`}
        loopReferenceResolver={id => id === 'L4'}
        onLoopOpen={id => opened.push(id)}
        text="see ~L4, not ~L5"
      />,
    );
    const links = anchorsOf(tree.root);
    should(links.map(link => link.props.href)).deepEqual(['/d/d1/loop/L4']);
    links[0]?.props.onClick(primaryClick());
    should(opened).deepEqual(['L4']);
    // Without a page to open it is no link; without an address it keeps the reference's own.
    should(anchorsOf(render(<Markdown loopReferenceResolver={() => true} text="see ~L4" />).root)).have.length(0);
    const bare = render(<Markdown loopReferenceResolver={() => true} onLoopOpen={() => undefined} text="see ~L4" />);
    should(anchorsOf(bare.root)).have.length(1);
  });

  test('should hand a proved surface reference to its opener, carrying daemon and session', () => {
    // Arrange
    const opened: ResolvedSurfaceReference[] = [];
    const tree = render(
      <Markdown
        onSurfaceOpen={reference => opened.push(reference)}
        surfaceReferenceResolver={lookup => ({
          state: 'open',
          daemonId: 'daemon-a' as DaemonId,
          sessionId: 's1',
          surface: lookup.surface,
          key: lookup.key,
        })}
        text="watch %terminal:a1b2c3d4e5f6"
      />,
    );

    // Act
    const anchor = anchorsOf(tree.root)[0];
    anchor?.props.onClick(primaryClick());

    // Assert
    should(anchor?.props.href).equal(
      '#fy-reference?kind=surface&daemon=daemon-a&session=s1&surface=terminal&key=a1b2c3d4e5f6',
    );
    should(opened).deepEqual([
      { kind: 'surface', daemonId: 'daemon-a' as DaemonId, sessionId: 's1', surface: 'terminal', key: 'a1b2c3d4e5f6' },
    ]);
  });

  test('should leave a proved surface inert when the host cannot open one', () => {
    // Act — no `onSurfaceOpen`: the pane that would show it is not mounted.
    const tree = render(
      <Markdown
        surfaceReferenceResolver={lookup => ({
          state: 'open',
          daemonId: 'daemon-a' as DaemonId,
          sessionId: 's1',
          surface: lookup.surface,
          key: lookup.key,
        })}
        text="watch %terminal:a1b2c3d4e5f6"
      />,
    );

    // Assert
    should(anchorsOf(tree.root)).be.empty();
  });

  test('should strike through a surface the daemon proved closed instead of linking it', () => {
    // Act
    const tree = render(
      <Markdown
        onSurfaceOpen={() => undefined}
        surfaceReferenceResolver={() => ({ state: 'closed' })}
        text="watch %terminal:a1b2c3d4e5f6"
      />,
    );

    // Assert
    should(anchorsOf(tree.root)).be.empty();
    should(JSON.stringify(tree.toJSON())).containEql('no longer open in this session');
  });

  test('should leave a proved reference inert when the host offers no opener for its kind', () => {
    // Act
    const tree = render(<Markdown taskReferenceResolver={() => true} text="see &F12" />);

    // Assert
    should(anchorsOf(tree.root)).be.empty();
  });

  test('should hand a proved skill reference to its opener under either sigil', () => {
    // Arrange
    const opened: string[] = [];
    const tree = render(
      <Markdown
        onSkillOpen={name => opened.push(name)}
        skillReferenceResolver={name => name === 'summary'}
        text="run /summary or $summary, never /missing"
      />,
    );

    // Act
    const anchors = anchorsOf(tree.root);
    for (const anchor of anchors) anchor.props.onClick(primaryClick());

    // Assert
    should(anchors.map(anchor => textOf(anchor))).deepEqual(['/summary', '$summary']);
    should(anchors[0]?.props.href).equal('#fy-reference?kind=skill&name=summary');
    should(opened).deepEqual(['summary', 'summary']);
  });

  test('should keep a proved agent reference as prose when it has nowhere to navigate', () => {
    // Act — the click handler prevents the browser's own navigation, so an
    // anchor without `onNavigate` would swallow the press and do nothing.
    const tree = render(<Markdown agentReferenceResolver={agentResolver(daemonA)} text="ping :zelda" />);

    // Assert
    should(anchorsOf(tree.root)).be.empty();
  });

  test('should let a modifier click fall through to the browser', () => {
    // Arrange
    const opened: string[] = [];
    const tree = render(
      <Markdown onTaskOpen={id => opened.push(id)} taskReferenceResolver={() => true} text="see &F12" />,
    );

    // Act
    anchorsOf(tree.root)[0]?.props.onClick({ ...primaryClick(), metaKey: true });
    anchorsOf(tree.root)[0]?.props.onClick({ ...primaryClick(), ctrlKey: true });
    anchorsOf(tree.root)[0]?.props.onClick({ ...primaryClick(), shiftKey: true });
    anchorsOf(tree.root)[0]?.props.onClick({ ...primaryClick(), altKey: true });
    anchorsOf(tree.root)[0]?.props.onClick({ ...primaryClick(), button: 1 });

    // Assert
    should(opened).be.empty();
  });

  test('should not act on a click a handler already consumed', () => {
    // Arrange
    const opened: string[] = [];
    const tree = render(
      <Markdown onTaskOpen={id => opened.push(id)} taskReferenceResolver={() => true} text="see &F12" />,
    );
    const consumed = primaryClick();
    consumed.preventDefault();

    // Act
    anchorsOf(tree.root)[0]?.props.onClick(consumed);

    // Assert
    should(opened).be.empty();
  });

  test('should render an authored reserved-envelope link as inert text', () => {
    // Arrange — the model wrote the reserved href into its own prose, with no
    // transform-origin mark to prove the plugin made it.
    const forged = `[&F12](${referenceHref({ kind: 'task', id: 'F12' })})`;

    // Act
    const tree = render(<Markdown onTaskOpen={() => undefined} taskReferenceResolver={() => true} text={forged} />);

    // Assert
    should(anchorsOf(tree.root)).be.empty();
  });
});

describe('Markdown escaped references', () => {
  const proved = (text: string) =>
    render(
      <Markdown
        agentReferenceResolver={agentResolver(daemonA)}
        onNavigate={() => undefined}
        onTaskOpen={() => undefined}
        taskReferenceResolver={() => true}
        text={text}
      />,
    );

  test('should keep an escaped sigil literal even though Markdown ate the backslash', () => {
    // Act
    const tree = proved('write \\:zelda to name an agent');

    // Assert — the reader escaped it, so it is prose, and the backslash is gone
    // exactly as Markdown intends.
    should(anchorsOf(tree.root)).be.empty();
    should(textOf(tree.root.findByType('p'))).equal('write :zelda to name an agent');
  });

  test('should still link the unescaped tokens around an escaped one', () => {
    // Act
    const tree = proved('\\:zelda names :zelda');

    // Assert
    should(anchorsOf(tree.root).map(anchor => textOf(anchor))).deepEqual([':zelda']);
  });

  test('should honour an escape on a continuation line of a block', () => {
    // Act — the source carries `> ` prefixes the parsed text does not.
    const tree = proved('> ping :zelda\n> and \\&F12\n');

    // Assert
    should(anchorsOf(tree.root).map(anchor => textOf(anchor))).deepEqual([':zelda']);
  });

  test('should refuse to link past source it cannot align rather than guess', () => {
    // Act — a character reference makes every later offset ambiguous, and
    // ambiguity about an author's escape is not proof they did not write one.
    const tree = proved('&amp; then :zelda');

    // Assert
    should(anchorsOf(tree.root)).be.empty();
    should(textOf(tree.root.findByType('p'))).equal('& then :zelda');
  });
});

describe('Markdown references inside code', () => {
  const agentInCode = (text: string) =>
    render(<Markdown agentReferenceResolver={agentResolver(daemonA)} onNavigate={() => undefined} text={text} />);

  test('should make a proved reference clickable inside an inline backtick span', () => {
    // Act
    const tree = agentInCode('run `send :zelda "hi"` now');

    // Assert
    const code = tree.root.findAllByType('code')[0] as ReactTestInstance;
    const anchor = anchorsOf(code)[0];
    should(anchor?.props['data-fy-reference']).equal('agent:daemon-a:s1');
    should(anchor?.props.title).equal("Open :zelda's session");
    should(textOf(anchor as ReactTestInstance)).equal(':zelda');
    // Every surrounding byte, including the quotes the code carries.
    should(textOf(code)).equal('send :zelda "hi"');
  });

  test('should open a code reference through the same click behaviour as prose', () => {
    // Arrange
    const visited: string[] = [];
    const tree = render(
      <Markdown agentReferenceResolver={agentResolver(daemonB)} onNavigate={to => visited.push(to)} text="`:zelda`" />,
    );

    // Act
    const anchor = anchorsOf(tree.root)[0];
    anchor?.props.onClick(primaryClick());
    anchor?.props.onClick({ ...primaryClick(), metaKey: true });

    // Assert — one navigation, and the modifier click fell through.
    should(visited).deepEqual(['/d/daemon-b/session/s1']);
  });

  test('should keep fence highlighting and byte-exact content while decorating', () => {
    // Arrange — `&&`, `<` and quotes all arrive as highlighter entities.
    const source = 'const a = b && c < 1 ? ":zelda" : \'x\';';

    // Act
    const tree = agentInCode(`\`\`\`ts\n${source}\n\`\`\``);

    // Assert
    const code = tree.root.findAllByType('code')[0] as ReactTestInstance;
    should(code.props.className).equal('hljs language-ts');
    should(code.props.dangerouslySetInnerHTML).be.undefined();
    should(textOf(code)).equal(source);
    should(code.findAllByType('span').some(span => String(span.props.className).startsWith('hljs-'))).be.true();
    should(anchorsOf(code)).have.length(1);
    should(textOf(anchorsOf(code)[0] as ReactTestInstance)).equal(':zelda');
  });

  test('should keep a fence untouched when no reference in it can be proved', () => {
    // Act
    const tree = render(<Markdown text={'```ts\nconst a = ":zelda";\n```'} />);

    // Assert — the highlighted-markup path is unchanged for ordinary code.
    const code = tree.root.findAllByType('code')[0];
    should(String(code?.props.dangerouslySetInnerHTML.__html)).containEql('hljs-string');
    should(anchorsOf(tree.root)).be.empty();
  });

  test('should leave an escaped token inside code literal, backslash included', () => {
    // Act
    const tree = agentInCode('`ping \\:zelda`');

    // Assert
    should(anchorsOf(tree.root)).be.empty();
    should(textOf(tree.root.findAllByType('code')[0] as ReactTestInstance)).equal('ping \\:zelda');
  });

  test('should leave a code reference inert when the host offers no opener for its kind', () => {
    // Act — proved, but this surface cannot open a task.
    const tree = render(<Markdown taskReferenceResolver={() => true} text="`see &F12`" />);

    // Assert
    should(anchorsOf(tree.root)).be.empty();
    should(textOf(tree.root.findAllByType('code')[0] as ReactTestInstance)).equal('see &F12');
  });
});
describe('Markdown file references', () => {
  const text = 'open @src/api.ts:12 please';

  test('should stay plain until the filesystem proves the path', () => {
    // Act
    const tree = render(<Markdown onCodeReferenceOpen={() => undefined} text={text} />);

    // Assert
    should(anchorsOf(tree.root)).be.empty();
  });

  test('should link and open a path the resolver canonicalised', async () => {
    // Arrange
    const opened: unknown[] = [];
    let tree = render(<Markdown text="" />);
    await runAsync(async () => {
      tree = render(
        <Markdown
          onCodeReferenceOpen={reference => opened.push(reference)}
          resolveFilePaths={async () => new Map([['src/api.ts', 'src/api.ts']])}
          text={text}
        />,
      );
      await Promise.resolve();
    });

    // Act
    anchorsOf(tree.root)[0]?.props.onClick(primaryClick());

    // Assert
    should(opened).deepEqual([{ path: 'src/api.ts', line: 12 }]);
  });

  test('should carry a line range through to the opener', async () => {
    // Arrange
    const opened: unknown[] = [];
    let tree = render(<Markdown text="" />);
    await runAsync(async () => {
      tree = render(
        <Markdown
          onCodeReferenceOpen={reference => opened.push(reference)}
          resolveFilePaths={async () => new Map([['src/api.ts', 'src/api.ts']])}
          text="open @src/api.ts:12-20"
        />,
      );
      await Promise.resolve();
    });

    // Act
    anchorsOf(tree.root)[0]?.props.onClick(primaryClick());

    // Assert
    should(opened).deepEqual([{ path: 'src/api.ts', line: 12, endLine: 20 }]);
  });

  test('should leave prose readable when the filesystem read fails', async () => {
    // Arrange
    let tree = render(<Markdown text="" />);
    await runAsync(async () => {
      tree = render(
        <Markdown
          onCodeReferenceOpen={() => undefined}
          resolveFilePaths={async () => {
            throw new Error('daemon offline');
          }}
          text={text}
        />,
      );
      await Promise.resolve();
    });

    // Assert
    should(anchorsOf(tree.root)).be.empty();
    should(textOf(tree.root.findByType('p'))).containEql('@src/api.ts:12');
  });

  test('should not ask the filesystem anything when there is no file candidate', async () => {
    // Arrange
    let asked = 0;

    // Act
    await runAsync(async () => {
      render(
        <Markdown
          onCodeReferenceOpen={() => undefined}
          resolveFilePaths={async () => {
            asked += 1;
            return new Map();
          }}
          text="no references here"
        />,
      );
      await Promise.resolve();
    });

    // Assert
    should(asked).equal(0);
  });

  test('should not ask the filesystem anything when no opener is offered', async () => {
    // Arrange
    let asked = 0;

    // Act
    await runAsync(async () => {
      render(
        <Markdown
          resolveFilePaths={async () => {
            asked += 1;
            return new Map();
          }}
          text={text}
        />,
      );
      await Promise.resolve();
    });

    // Assert
    should(asked).equal(0);
  });

  test('should abandon an in-flight read when the text changes under it', async () => {
    // Arrange
    let aborted = false;
    const tree = render(<Markdown text="" />);
    await runAsync(async () => {
      tree.update(
        <Markdown
          onCodeReferenceOpen={() => undefined}
          resolveFilePaths={async (_candidates, signal) =>
            new Promise(resolve => {
              signal.addEventListener('abort', () => {
                aborted = true;
                resolve(new Map());
              });
            })
          }
          text={text}
        />,
      );
      await Promise.resolve();
    });

    // Act
    await runAsync(async () => {
      tree.update(<Markdown onCodeReferenceOpen={() => undefined} text="open @src/other.ts" />);
      await Promise.resolve();
    });

    // Assert
    should(aborted).be.true();
  });
});

describe('referenceHasTrustedOrigin', () => {
  const reference: ResolvedReference = { kind: 'task', id: 'F12' };

  test('should re-prove a link the transform itself stamped', () => {
    // Act
    const actual = referenceHasTrustedOrigin(
      { properties: { 'data-fy-reference': referenceIdentity(reference) } },
      reference,
      { task: () => true },
    );

    // Assert
    should(actual).deepEqual(reference);
  });

  test('should refuse a link whose origin mark is missing, wrong, or absent entirely', () => {
    // Assert
    should(referenceHasTrustedOrigin({ properties: {} }, reference, { task: () => true })).be.null();
    should(
      referenceHasTrustedOrigin({ properties: { 'data-fy-reference': 'task:F99' } }, reference, { task: () => true }),
    ).be.null();
    should(referenceHasTrustedOrigin(null, reference, { task: () => true })).be.null();
    should(referenceHasTrustedOrigin(undefined, reference, { task: () => true })).be.null();
  });

  test('should refuse a stamped link the resolver no longer proves', () => {
    // Act
    const actual = referenceHasTrustedOrigin(
      { properties: { 'data-fy-reference': referenceIdentity(reference) } },
      reference,
      { task: () => false },
    );

    // Assert
    should(actual).be.null();
  });
});

describe('fy-location fences', () => {
  const block = (...lines: string[]) => ['```fy-location', ...lines, '```'].join('\n');
  const fixLines = [
    'latitude: 51.50735',
    'longitude: -0.12776',
    'accuracy: 20 m',
    'captured: 2026-10-21T12:00:00.000Z',
  ];

  test('should draw a well-formed location block as a chip', () => {
    const tree = render(<Markdown text={block(...fixLines, 'place: Home')} />);
    const chips = tree.root.findAllByType(LocationChip);
    should(chips).have.length(1);
    should(chips[0]?.props.fix.place).equal('Home');
    should(chips[0]?.props.fix.latitude).equal(51.50735);
  });

  test('should leave a malformed location block as an ordinary code fence', () => {
    const tree = render(<Markdown text={block('latitude: nowhere')} />);
    should(tree.root.findAllByType(LocationChip)).be.empty();
    should(tree.root.findAllByType('pre')).have.length(1);
  });

  const codeNode = (className: unknown, value: unknown = 'latitude: 1\n') => ({
    children: [{ type: 'element', tagName: 'code', properties: { className }, children: [{ type: 'text', value }] }],
  });

  test('should read the body of a fy-location fence, without the newline hast added', () => {
    should(locationFenceBody(codeNode(['language-fy-location']))).equal('latitude: 1');
  });

  test('should refuse anything that is not a fy-location code element holding text', () => {
    should(locationFenceBody(null)).be.null();
    should(locationFenceBody({})).be.null();
    should(locationFenceBody({ children: [{ type: 'element', tagName: 'span' }] })).be.null();
    should(locationFenceBody({ children: [{ type: 'element', tagName: 'code', properties: {} }] })).be.null();
    should(locationFenceBody(codeNode(['language-ts']))).be.null();
    should(locationFenceBody(codeNode('language-fy-location'))).be.null();
    should(
      locationFenceBody({
        children: [
          { type: 'element', tagName: 'code', properties: { className: ['language-fy-location'] }, children: [] },
        ],
      }),
    ).be.null();
    should(locationFenceBody(codeNode(['language-fy-location'], 7))).be.null();
  });
});
