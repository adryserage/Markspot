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
    "# can listen to Markspot's \"Send to Claude\" (markspot launch).",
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
    "# can listen to Markspot's \"Send to Claude\" (markspot launch).",
    "function claude {",
    `    if (Test-Path -LiteralPath ${psQuote(cliPath)}) { & ${psQuote(nodePath)} ${psQuote(cliPath)} launch @args }`,
    "    else { & (Get-Command claude -CommandType Application | Select-Object -First 1) @args }",
    "}",
    END,
  ];
}

const BOM = "﻿";

interface BlockOptions {
  /**
   * PowerShell reads both line endings: the block takes those of the file, and a BOM if it is not ASCII, as PowerShell
   * 5.1 reads a file without a BOM as ANSI (C:\Users\Élodie). bash and zsh refuse CRLF: their block never has it.
   */
  powershell?: boolean;
}

/** Each line keeps its own "\r": a file can mix both endings. */
function split(content: string): { bom: string; lines: string[] } {
  const bom = content.startsWith(BOM) ? BOM : "";
  return { bom, lines: content.slice(bom.length).split("\n") };
}

const bare = (line: string) => line.replace(/\r$/, "");

/** Start and end (inclusive) of each block. A marker alone is a line like another. */
function blockRanges(lines: string[]): [number, number][] {
  const ranges: [number, number][] = [];
  let start = -1;
  for (const [i, line] of lines.entries()) {
    if (bare(line) === BEGIN) start = i;
    else if (bare(line) === END && start >= 0) {
      ranges.push([start, i]);
      start = -1;
    }
  }
  return ranges;
}

/** Removes these blocks, each with the empty line that upsertBlock had put before it. */
function cut(lines: string[], ranges: [number, number][]): void {
  for (const [start, end] of ranges.reverse()) {
    const from = start > 0 && bare(lines[start - 1]!) === "" ? start - 1 : start;
    // At the very end of the file, the line before keeps its line ending.
    lines.splice(from, end - from + 1, ...(end === lines.length - 1 ? [""] : []));
  }
}

export function hasBlock(content: string, block: string[], { powershell = false }: BlockOptions = {}): boolean {
  const { lines } = split(content);
  const [range, ...others] = blockRanges(lines);
  if (!range || others.length > 0) return false;
  const found = lines.slice(range[0], range[1] + 1);
  return (powershell ? found.map(bare) : found).join("\n") === block.join("\n");
}

/** Replaces the block, or adds it at the end after an empty line. */
export function upsertBlock(content: string, block: string[], { powershell = false }: BlockOptions = {}): string {
  const parts = split(content);
  const { lines } = parts;
  const bom = parts.bom || (powershell && /[^\x00-\x7f]/.test(block.join("")) ? BOM : "");
  const cr = powershell && content.includes("\r\n") ? "\r" : "";
  const added = block.map((line) => line + cr);
  const [first, ...others] = blockRanges(lines);
  if (first) {
    cut(lines, others); // an earlier version could add a second one
    if (!powershell && lines[first[0] - 1] === "\r") lines[first[0] - 1] = ""; // bash would run it as a command
    lines.splice(first[0], first[1] - first[0] + 1, ...added);
    return bom + lines.join("\n");
  }
  const last = lines.pop()!;
  if (last !== "") lines.push(last + cr);
  if (lines.length > 0) lines.push(cr);
  return bom + [...lines, ...added, ""].join("\n");
}

/** Removes the block and the empty line that upsertBlock had put before it. */
export function removeBlock(content: string): string {
  const { bom, lines } = split(content);
  cut(lines, blockRanges(lines));
  return bom + lines.join("\n");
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
