// The link that `markspot link` shows and that the person pastes in the "Setup" page.

export interface RemoteLink {
  /** Origin only, without a trailing slash: https://host or http://localhost:port. */
  url: string;
  token: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The origin of an address where notes may go, or null. In clear text only to this computer
 * (the entrance of a tunnel): everywhere else, https is required.
 */
export function remoteOrigin(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const safe = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!safe || url.username || url.password || url.pathname !== "/" || url.search) return null;
  return url.origin;
}

export function parseLink(text: string): RemoteLink | null {
  const [address = "", token = "", ...rest] = text.trim().split("#");
  const url = remoteOrigin(address);
  return url && rest.length === 0 && /^[\w-]{43}$/.test(token) ? { url, token } : null;
}
