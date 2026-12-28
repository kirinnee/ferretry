import { TextLink } from '@ferretry/app/ui';
import type { LinkSlotProps } from 'durian-diff/react/strict';

/**
 * EVERY LINK OF THE DIFF IS OURS. Without this slot the package draws its own bare `<a>`, and the address that stands beside a stranger's
 * words (`AddressesShown`) reaches only OUR link. It is the same link the pull request's own text uses (`GithubText`): the app's one
 * `TextLink`, where "Open links in" says, the address in its title. The address has already passed our door (`hypermediaUrlPolicy`) at the
 * parse and at the draw.
 */
export function DiffLink({ href, title, children }: LinkSlotProps) {
  return (
    <TextLink data-gh-link="" href={href} title={title ?? href}>
      {children}
    </TextLink>
  );
}
