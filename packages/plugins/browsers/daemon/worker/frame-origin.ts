import { documentOrigin, originOfUrl } from '../target/lib/document-origin.ts';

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

/** The main document's browser-owned security origin, for clipboard attribution. No child is ever selected by URL. */
export async function trustedFrameOrigin(cdp: FrameOriginCdp): Promise<string> {
  const tree = (await cdp.send('Page.getFrameTree', {}).catch(() => undefined)) as { frameTree?: TreeNode } | undefined;
  const frame = tree?.frameTree?.frame;
  const origin = documentOrigin(frame?.securityOrigin);
  return frame !== undefined && origin !== 'null' && origin === originOfUrl(addressOf(frame)) ? origin : 'null';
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
