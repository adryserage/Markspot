// The hook of the page as one function, written by build.mjs from page-hook.ts (dist/page-hook-func.js).

/** Runs in the page with the key that the extension made; gives it back when the hook is new there and kept it. */
export function pageHook(readKey: number[]): number[] | undefined;
