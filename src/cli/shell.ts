// Shell integration: `install` adds a `claude` function that goes through `markspot launch`,
// so that each interactive session can listen to Markspot with no command to remember.
// The block is between two markers: `install` replaces it, `uninstall` removes it, and the rest
// of the file stays the same byte for byte (BOM and line endings included).
// Pure, tested in tests/unit/shell.test.ts.

import { posix } from "node:path";
import type { Platform } from "../core/paths.ts";
import { shQuote } from "./launcher.ts";

export const BEGIN = "# >>> markspot >>>";
export const END = "# <<< markspot <<<";

/** sh, bash and zsh: if the launcher is gone, `claude` is still the real claude. */
export function shBlock(launcher: string): string[] {
  const q = shQuote(launcher);
  return [
    BEGIN,
    "# Added by markspot install, removed by markspot uninstall: each interactive claude session",
    "# can listen to Markspot's \"Envoyer a Claude\" (markspot launch).",
    // A claude alias defined above would be expanded in the definition: remove it first.
    "unalias claude 2>/dev/null",
    "function claude {",
    `  if [ -x ${q} ]; then ${q} launch "$@"; else command claude "$@"; fi`,
    "}",
    END,
  ];
}

/** Single quotes for PowerShell: only the apostrophe is doubled. */
export const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** PowerShell: node is called directly (a .bat would read % and ! again and prompt on Ctrl+C). ASCII only. */
export function psBlock(nodePath: string, cliPath: string): string[] {
  return [
    BEGIN,
    "# Added by markspot install, removed by markspot uninstall: each interactive claude session",
    "# can listen to Markspot's \"Envoyer a Claude\" (markspot launch).",
    "function claude {",
    `    if (Test-Path -LiteralPath ${psQuote(cliPath)}) { & ${psQuote(nodePath)} ${psQuote(cliPath)} launch @args }`,
    "    else { & (Get-Command claude -CommandType Application | Select-Object -First 1) @args }",
    "}",
    END,
  ];
}

const BOM = "﻿";

function split(content: string): { bom: string; eol: string; lines: string[] } {
  const bom = content.startsWith(BOM) ? BOM : "";
  const body = content.slice(bom.length);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  return { bom, eol, lines: body === "" ? [] : body.split(eol) };
}

/** Start and end (inclusive) of the block, or null. */
function blockRange(lines: string[]): [number, number] | null {
  const start = lines.indexOf(BEGIN);
  if (start < 0) return null;
  const end = lines.indexOf(END, start);
  return end < 0 ? null : [start, end];
}

export function hasBlock(content: string, block: string[]): boolean {
  const { lines } = split(content);
  const range = blockRange(lines);
  return range !== null && lines.slice(range[0], range[1] + 1).join("\n") === block.join("\n");
}

/**
 * Replaces the block, or adds it at the end after an empty line. bomIfNonAscii: PowerShell 5.1 reads
 * a file without a BOM as ANSI, so a path with accents (C:\Users\Élodie) needs a BOM.
 */
export function upsertBlock(content: string, block: string[], options: { bomIfNonAscii?: boolean } = {}): string {
  const parts = split(content);
  const { eol, lines } = parts;
  const bom = parts.bom || (options.bomIfNonAscii && /[^\x00-\x7f]/.test(block.join("")) ? BOM : "");
  const range = blockRange(lines);
  if (range) {
    lines.splice(range[0], range[1] - range[0] + 1, ...block);
    return bom + lines.join(eol);
  }
  const body = lines.join(eol);
  const trimmed = body.replace(/(\r?\n)+$/, "");
  return bom + (trimmed === "" ? "" : trimmed + eol + eol) + block.join(eol) + eol;
}

/** Removes the block and the empty line that upsertBlock had put before it. */
export function removeBlock(content: string): string {
  const { bom, eol, lines } = split(content);
  const range = blockRange(lines);
  if (!range) return content;
  const [start, end] = range;
  const from = start > 0 && lines[start - 1] === "" ? start - 1 : start;
  lines.splice(from, end - from + 1);
  return bom + lines.join(eol);
}

/**
 * The startup files to update: .zshrc and .bashrc (and .bash_profile on macOS) if they exist, plus the one of the person's
 * shell ($SHELL), created if needed (macOS often has no .zshrc). Fish is not supported.
 */
export function rcTargets(
  platform: Platform,
  home: string,
  env: { SHELL?: string | undefined; ZDOTDIR?: string | undefined },
  exists: (path: string) => boolean,
): string[] {
  if (platform === "win32") return [];
  const zshrc = posix.join(env.ZDOTDIR || home, ".zshrc");
  const bashrc = posix.join(home, ".bashrc");
  const bashProfile = posix.join(home, ".bash_profile");
  const targets = new Set<string>();
  for (const file of [zshrc, bashrc]) if (exists(file)) targets.add(file);
  if (platform === "darwin" && exists(bashProfile)) targets.add(bashProfile);
  const shell = posix.basename(env.SHELL ?? "");
  if (shell === "zsh") targets.add(zshrc);
  if (shell === "bash") targets.add(platform === "darwin" && !exists(bashrc) ? bashProfile : bashrc);
  return [...targets];
}
