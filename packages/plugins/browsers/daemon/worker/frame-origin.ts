import { documentOrigin, originOfUrl } from '../target/lib/fields.ts';

/** The page's DevTools session, as far as a frame-origin read needs it. */
export interface FrameOriginCdp {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
}

/** One frame as DevTools lists it: the address it shows and the security origin the BROWSER holds for it. */
interface TreeFrame {
  readonly id?: unknown;
  readonly loaderId?: unknown;
  readonly url?: unknown;
  readonly urlFragment?: unknown;
  readonly securityOrigin?: unknown;
}
interface TreeNode {
  readonly frame?: TreeFrame;
  readonly childFrames?: readonly TreeNode[];
}

/** Everything under a frame tree, the root first. */
function flatten(node: TreeNode | undefined): readonly TreeFrame[] {
  if (node?.frame === undefined) return [];
  return [node.frame, ...(node.childFrames ?? []).flatMap(flatten)];
}

/** A frame's address as Playwright reports it: DevTools gives the fragment apart. */
function addressOf(frame: TreeFrame): string {
  return (
    (typeof frame.url === 'string' ? frame.url : '') + (typeof frame.urlFragment === 'string' ? frame.urlFragment : '')
  );
}

/**
 * The security origin of a document, taken from where a page CANNOT write it: the browser's own frame tree (DevTools
 * `Page.getFrameTree`), never `self.origin` / `window.origin`, which is `[Replaceable]` and which any page script (a
 * sandboxed one too) overwrites. `url` names the frame (the address Playwright reports for it); absent, it is the main
 * document. The answer is an origin ONLY when the browser's origin equals the origin of that frame's own address: a
 * sandboxed document (opaque origin), a frame whose address and origin differ, a frame that cannot be told apart from
 * another of the same address with a different origin, or one that is not in the tree all answer `null` (which the
 * Vault refuses on the card).
 */
export async function trustedFrameOrigin(cdp: FrameOriginCdp, url?: string): Promise<string> {
  const tree = (await cdp.send('Page.getFrameTree', {}).catch(() => undefined)) as { frameTree?: TreeNode } | undefined;
  const frames = flatten(tree?.frameTree);
  const root = frames[0];
  if (root === undefined) return 'null';
  const named = url === undefined ? [root] : frames.filter(frame => addressOf(frame) === url);
  if (named.length === 0) return 'null';
  const answers = new Set(
    named.map(frame => {
      const claimed = documentOrigin(frame.securityOrigin);
      return claimed !== 'null' && claimed === originOfUrl(addressOf(frame)) ? claimed : 'null';
    }),
  );
  const [only] = [...answers];
  return answers.size === 1 && only !== undefined ? only : 'null';
}

/** A document selected ONLY by browser frame identity, with its loader and trusted origin. */
export async function frameDocument(
  cdp: FrameOriginCdp,
  frameId: string,
): Promise<
  | {
      readonly loaderId: string;
      readonly origin: string;
    }
  | undefined
> {
  const tree = (await cdp.send('Page.getFrameTree', {}).catch(() => undefined)) as { frameTree?: TreeNode } | undefined;
  const frame = flatten(tree?.frameTree).find(each => each.id === frameId);
  const origin = documentOrigin(frame?.securityOrigin);
  if (
    frame === undefined ||
    typeof frame.loaderId !== 'string' ||
    frame.loaderId === '' ||
    origin === 'null' ||
    origin !== originOfUrl(addressOf(frame))
  )
    return undefined;
  return { loaderId: frame.loaderId, origin };
}
