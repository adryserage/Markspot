// Chrome id of an extension from the public key of the manifest ("key" field):
// sha256 of the DER key, first 32 hexadecimal digits mapped to a-p.

import { createHash } from "node:crypto";

export function extensionIdFromKey(base64Key: string): string {
  return createHash("sha256")
    .update(Buffer.from(base64Key, "base64"))
    .digest("hex")
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}
