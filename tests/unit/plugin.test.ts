// The Claude Code plugin at the root of the repository, and the prompt that installs everything.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const json = (path: string) => JSON.parse(read(path));

test("the plugin and its marketplace name the same plugin, at the version of the package", () => {
  const pkg = json("package.json");
  const plugin = json(".claude-plugin/plugin.json");
  const { plugins } = json(".claude-plugin/marketplace.json");
  assert.equal(plugins.length, 1);
  assert.equal(plugin.name, pkg.name);
  assert.equal(plugins[0].name, pkg.name);
  assert.equal(plugin.version, pkg.version);
  const lock = json("package-lock.json");
  assert.deepEqual([lock.version, lock.packages[""].version], [pkg.version, pkg.version], "package-lock.json");
  assert.equal(plugins[0].version ?? pkg.version, pkg.version);
  assert.equal(plugin.license, pkg.license);
  assert.ok(existsSync(`${plugins[0].source}/.claude-plugin/plugin.json`));
  for (const skill of plugin.skills) assert.ok(existsSync(`${skill}/SKILL.md`), skill);
  assert.ok(existsSync("commands/install.md"));
  // install registers this same command: Claude Code then starts one server, not two.
  assert.deepEqual(plugin.mcpServers, { markspot: { command: "markspot", args: ["mcp"] } });
  assert.ok(!existsSync(".mcp.json"), "it would also be this repository's own server");
});

/** The block to copy: the only one of the README without a shell language. */
const promptOf = (readme: string) => /```text\n([\s\S]*?)```/.exec(read(readme))?.[1] ?? assert.fail(`no prompt in ${readme}`);

test("the prompt installs and checks, without sudo or a permission turned off", () => {
  const command = read("commands/install.md");
  assert.ok(command.includes(promptOf("README.md")), "/markspot:install gives the same prompt as the README");
  for (const [name, text] of [["README.md", promptOf("README.md")], ["README.fr.md", promptOf("README.fr.md")], ["commands/install.md", command]] as const) {
    const commands = [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
    assert.ok(commands.includes("npm install -g markspot && markspot install"), name);
    assert.ok(commands.includes("markspot doctor"), name);
    for (const line of commands) assert.doesNotMatch(line, /sudo/, name);
    assert.match(text, /(without|sans) sudo/, name);
    assert.doesNotMatch(text.replace(/(without|sans) sudo/g, ""), /sudo|dangerously|bypassPermissions|allowed-tools/i, name);
  }
});
