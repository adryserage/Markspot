// Lancer : npm run build && node --test tests/smoke-install.ts
// install, puis le contrôle du programme lancé par le navigateur, avec une fausse commande claude.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("install follows CLAUDE_CONFIG_DIR and the checks remember it", { skip: process.platform === "win32" }, async () => {
  const home = await mkdtemp(join(tmpdir(), "markspot-profile-"));
  try {
    const profile = join(home, "profile-2");
    // Garde l'enregistrement dans le profil reçu, comme Claude Code.
    const fake = `#!/bin/sh
f="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/mcp"
case "$2" in
  get) [ -f "$f" ] && cat "$f" ;;
  add) mkdir -p "$(dirname "$f")"; printf '  Command: %s\\n  Args: %s %s\\n' "$7" "$8" "$9" > "$f" ;;
  remove) rm -f "$f" ;;
esac
`;
    await mkdir(join(home, "bin"));
    await writeFile(join(home, "bin", "claude"), fake);
    await chmod(join(home, "bin", "claude"), 0o755);
    const { CLAUDE_CONFIG_DIR: _mine, ...inherited } = process.env;
    const env = { ...inherited, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "share"), PATH: `${join(home, "bin")}:/usr/bin:/bin` };
    const markspot = (command: string, extra: NodeJS.ProcessEnv = {}) =>
      spawnSync(process.execPath, [resolve("dist/cli.js"), command, ...(command === "install" ? ["--browser", "chrome", "--no-shell"] : [])], { env: { ...env, ...extra }, encoding: "utf8" }).stdout;

    const installed = markspot("install", { CLAUDE_CONFIG_DIR: profile });
    assert.match(installed, /applied {2}skill \(.*profile-2/, installed);
    assert.ok((await lstat(join(profile, "skills", "markspot"))).isSymbolicLink());
    assert.match(await readFile(join(profile, "mcp"), "utf8"), /cli\.js mcp/);
    await assert.rejects(lstat(join(home, ".claude")), "the default profile is left alone");

    // Sans la variable, comme le programme lancé par le navigateur.
    assert.match(markspot("doctor"), /ok {7}MCP server[^\n]*\n(.*\n)*ok {7}skill \(.*profile-2/);

    // Deux profils : chaque uninstall défait le sien, le dernier installé puis celui du terminal.
    const other = { CLAUDE_CONFIG_DIR: join(home, "profile-3") };
    markspot("install", other);
    markspot("uninstall");
    await assert.rejects(lstat(join(home, "profile-3", "skills", "markspot")));
    await assert.rejects(lstat(join(home, "profile-3", "mcp")));
    assert.ok(await lstat(join(profile, "mcp")), "the other profile waits for its own uninstall");
    markspot("uninstall", { CLAUDE_CONFIG_DIR: profile });
    await assert.rejects(lstat(join(profile, "skills", "markspot")));
    await assert.rejects(lstat(join(profile, "mcp")));

    // Une installation depuis un terminal sans la variable vise le profil par défaut.
    assert.match(markspot("install"), /applied {2}skill \(.*\.claude\/skills/);
    assert.match(markspot("doctor"), /ok {7}skill \(.*\.claude\/skills/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
