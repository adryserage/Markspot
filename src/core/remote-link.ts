// Le lien que `markspot link` affiche et que la personne colle dans la page « Installation ».

export interface RemoteLink {
  /** Origine seule, sans barre finale : https://hôte ou http://localhost:port. */
  url: string;
  token: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * L'origine d'une adresse où des notes peuvent partir, ou null. En clair seulement vers ce poste
 * (l'entrée d'un tunnel) : partout ailleurs, il faut https.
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
