/**
 * THE ADDRESS A SIGN-IN WITH NO SAVED ACCOUNT OPENS: what the ferret gave, with its path kept, over https only. A bare host
 * (`example.com`) is opened at its front page; a URL keeps its path and query so a ferret can point at the login page itself;
 * a fragment never travels. Anything that is not https is nothing: the machine opens no page it would type a password into
 * over a plain connection. `host` is the host Accounts already read from the same words (the place), and must be the URL's own.
 */
export function freshSignInUrl(site: string, host: string): string | undefined {
  const text = site.trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined;
    if (url.hostname.toLowerCase() !== host.toLowerCase().split(':')[0]) return undefined;
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}
