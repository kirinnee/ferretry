import { TextLink } from '@ferretry/app/ui';
import type { LinkSlotProps } from 'durian-markdown/react/strict';

/**
 * EVERY LINK OF THE DIFF IS OURS. Without this slot the package draws its own bare `<a>`, and the address that stands beside a stranger's
 * words (`AddressesShown`) reaches only OUR link. It is the same link the pull request's own text uses (`GithubText`): the app's one
 * `TextLink`, where "Open links in" says, and ALWAYS the address in its title: the title a text gave is the author's words, the address is
 * the page's. The address has already passed our door (`hypermediaUrlPolicy`) at the parse and at the draw.
 *
 * A link to a heading of the same text (`#heading`) goes nowhere: the file is drawn twice (before and after) and an address of the
 * page is not for a text of strangers to move. It is drawn as its words.
 */
export function DiffLink({ href, children }: LinkSlotProps) {
  if (href.startsWith('#')) return <span data-md-diff-inpage="">{children}</span>;
  return (
    <TextLink data-gh-link="" href={href} title={href}>
      {children}
    </TextLink>
  );
}
