import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { BEGIN, END, hasBlock, psBlock, psQuote, rcTargets, removeBlock, shBlock, upsertBlock } from "../../src/cli/shell.ts";

const block = shBlock("/home/jo/.config/markspot/bin/markspot");

test("the block is added once, replaced in place, and removed leaving the rest byte for byte", () => {
  const original = "export PATH=$HOME/bin:$PATH\nalias ll='ls -l'\n";
  const once = upsertBlock(original, block);
  assert.ok(hasBlock(once, block));
  assert.equal(upsertBlock(once, block), once, "idempotent");
  const newer = shBlock("/opt/markspot");
  const replaced = upsertBlock(once, newer);
  assert.equal(replaced.split(BEGIN).length, 2, "never two blocks");
  assert.ok(hasBlock(replaced, newer) && !hasBlock(replaced, block));
  assert.equal(removeBlock(once), original);
  assert.equal(removeBlock(original), original, "nothing to remove");
  assert.equal(upsertBlock("", block), `${block.join("\n")}\n`, "a new file holds only the block");
});

test("a Windows profile keeps its BOM and CRLF line endings", () => {
  const original = "\uFEFF# profil\r\nImport-Module PSReadLine\r\n";
  const ps = psBlock("C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\Jean D'Arc\\markspot\\dist\\cli.js");
  const once = upsertBlock(original, ps, { powershell: true });
  assert.ok(once.startsWith("\uFEFF"));
  assert.ok(!once.replaceAll("\r\n", "").includes("\n"), "CRLF everywhere");
  assert.ok(hasBlock(once, ps, { powershell: true }));
  assert.equal(removeBlock(once), original);
  const accented = psBlock("C:\\Program Files\\nodejs\\node.exe", "C:\\Users\\Élodie\\markspot\\dist\\cli.js");
  assert.ok(upsertBlock("# profil\r\n", accented, { powershell: true }).startsWith("\uFEFF"), "an accented path gets a BOM for PowerShell 5.1");
  assert.ok(!upsertBlock("# profil\r\n", ps, { powershell: true }).startsWith("\uFEFF"), "an ASCII block leaves the file as it was");
});

test("one line with a Windows ending does not break the function of the other lines", { skip: process.platform === "win32" }, () => {
  const mixed = "export A=1\n# pasted from Windows\r\nexport B=2\n";
  const shell = (content: string) => spawnSync("bash", ["--norc", "-c", `${content}\ntype -t claude`], { encoding: "utf8" });
  for (const content of [upsertBlock(mixed, block), upsertBlock("export A=1\n", block) + "# pasted from Windows\r\n"]) {
    assert.ok(hasBlock(content, block));
    const { stdout, stderr } = shell(content);
    assert.deepEqual([stdout.trim(), stderr], ["function", ""]);
  }
  // What an earlier version wrote: all in CRLF, or a second block after the first.
  const broken = `${mixed}\r\n${block.join("\r\n")}\r\n`;
  for (const content of [broken, upsertBlock("export A=1\n", block) + broken]) {
    assert.ok(!hasBlock(content, block), "install has to repair it");
    const repaired = upsertBlock(content, block);
    assert.equal(shell(repaired).stderr, "");
    assert.equal(repaired.split(BEGIN).length, 2, "never two blocks");
    assert.ok(!removeBlock(content).includes(BEGIN));
  }
});

test("whatever the file holds, one block goes in and comes out without a change to the rest", () => {
  const parts = ["a", "é", "", "\uFEFF", BEGIN, END, "# x", " "];
  let seed = 1;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const ps = psBlock("C:\\node.exe", "C:\\cli.js");
  for (let round = 0; round < 20_000; round++) {
    let original = next(4) === 0 ? "\uFEFF" : "";
    for (let lines = next(7); lines > 0; lines--) original += parts[next(parts.length)]! + (lines > 1 || next(2) ? ["\n", "\r\n"][next(2)] : "");
    const powershell = next(2) === 0;
    const mine = powershell ? ps : block;
    let clean = original;
    while (removeBlock(clean) !== clean) clean = removeBlock(clean); // markers inside markers
    const once = upsertBlock(clean, mine, { powershell });
    const about = JSON.stringify({ original, powershell });
    assert.ok(hasBlock(once, mine, { powershell }), about);
    assert.equal(upsertBlock(once, mine, { powershell }), once, about);
    const body = clean.replace(/^\uFEFF/, "");
    const removed = removeBlock(once);
    assert.ok(removed === clean || (!body.endsWith("\n") && [`${clean}\n`, `${clean}\r\n`].includes(removed)), about);
    const repaired = upsertBlock(original, mine, { powershell });
    assert.ok(hasBlock(repaired, mine, { powershell }), about);
  }
});

test("paths are quoted for sh and PowerShell", () => {
  assert.ok(shBlock("/home/o'brien/bin/markspot").some((l) => l.includes(`'/home/o'\\''brien/bin/markspot'`)));
  assert.equal(psQuote("C:\\Users\\Jean D'Arc"), "'C:\\Users\\Jean D''Arc'");
  assert.equal(block[0], BEGIN);
  assert.ok(block.indexOf("unalias claude 2>/dev/null") < block.indexOf("function claude {"), "an older alias cannot break the function");
  assert.equal(block.at(-1), END);
});

test("rcTargets: existing rc files plus the one of $SHELL; nothing on Windows", () => {
  const has = (files: string[]) => (p: string) => files.includes(p);
  assert.deepEqual(rcTargets("linux", "/home/jo", { SHELL: "/bin/zsh" }, has(["/home/jo/.bashrc"])), ["/home/jo/.bashrc", "/home/jo/.zshrc"]);
  assert.deepEqual(rcTargets("darwin", "/Users/jo", { SHELL: "/bin/zsh" }, has([])), ["/Users/jo/.zshrc"]);
  assert.deepEqual(rcTargets("darwin", "/Users/jo", { SHELL: "/bin/bash" }, has([])), ["/Users/jo/.bash_profile"]);
  assert.deepEqual(rcTargets("linux", "/home/jo", { SHELL: "/usr/bin/fish", ZDOTDIR: "/home/jo/.config/zsh" }, has(["/home/jo/.config/zsh/.zshrc"])), [
    "/home/jo/.config/zsh/.zshrc",
  ]);
  assert.deepEqual(rcTargets("win32", "C:\\Users\\jo", {}, () => true), []);
});
