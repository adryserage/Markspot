// Runs in the extension's own world before the scripts of a page on localhost, just before page-hook.ts
// when it listens from page load: receives the key that lets the extension ask for the responses.
// No script of the page has run yet: none can hear it. A later event, that the page would forge, only
// gives a wrong key. The key: eight numbers, joined by dots.

import type { READ_KEY } from "./page-events.ts";

/** Written here again: importing it would bring the whole masking into this file. */
const NAME: typeof READ_KEY = "markspotReadKey";

addEventListener(NAME, (event) => void ((globalThis as unknown as Record<string, unknown>)[NAME] = (event as CustomEvent).detail), { once: true });
