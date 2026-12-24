// Values injected by build.mjs (esbuild `define`). The id comes from the public key in
// extension/manifest.json: a single source, nothing to copy by hand.

declare const __MARKSPOT_EXTENSION_ID__: string;
declare const __MARKSPOT_VERSION__: string;

export const EXTENSION_ID = __MARKSPOT_EXTENSION_ID__;
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
export const VERSION = __MARKSPOT_VERSION__;
