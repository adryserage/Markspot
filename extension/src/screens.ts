// Screen sizes chosen in the "Options" page, kept in chrome.storage.local (key "screenWidths") as typed: "375, 768, 1440".

import { DEFAULT_WIDTHS, parseScreenWidths } from "../../src/core/screens.ts";

export const WIDTHS_KEY = "screenWidths";

export async function readScreenWidths(): Promise<number[]> {
  const stored = await chrome.storage.local.get(WIDTHS_KEY).catch(() => ({}) as Record<string, unknown>);
  return parseScreenWidths(stored[WIDTHS_KEY]) ?? DEFAULT_WIDTHS;
}
