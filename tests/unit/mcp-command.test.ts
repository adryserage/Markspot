import assert from "node:assert/strict";
import { test } from "node:test";
import { hasActivePlugin, mcpCommandMatches, registeredMcpCommand } from "../../src/cli/install.ts";

// Output of `claude mcp get markspot` (Claude Code 2.1), Windows line endings included.
const output = (command: string, args: string) =>
  [
    "markspot:",
    "  Scope: User config (available in all your projects)",
    "  Status: ✔ Connected",
    "  Type: stdio",
    `  Command: ${command}`,
    `  Args: ${args}`,
    "  Environment:",
    "",
    "To remove this server, run: claude mcp remove markspot -s user",
  ].join("\r\n");

const node = "C:\\Users\\a\\AppData\\Local\\Programs\\nodejs\\node.exe";
const npmCli = "C:\\Users\\a\\AppData\\Local\\Programs\\nodejs\\node_modules\\markspot\\dist\\cli.js";
const cloneCli = "S:\\Projets\\Markspot\\dist\\cli.js";

test("reads the registered command and arguments", () => {
  assert.deepEqual(registeredMcpCommand(output(node, `${npmCli} mcp`)), { command: node, args: `${npmCli} mcp` });
  assert.equal(registeredMcpCommand("No MCP server found with name: markspot"), null);
});

test("the same node and cli.js match; an old clone path or another node does not", () => {
  assert.equal(mcpCommandMatches(output(node, `${npmCli} mcp`), [node, npmCli, "mcp"], true), true);
  assert.equal(mcpCommandMatches(output(node, `${cloneCli} mcp`), [node, npmCli, "mcp"], true), false, "path left by a git clone");
  assert.equal(mcpCommandMatches(output("/usr/bin/node", `${npmCli} mcp`), [node, npmCli, "mcp"], true), false);
  assert.equal(mcpCommandMatches(output(node, npmCli), [node, npmCli, "mcp"], true), false, "the mcp argument is missing");
  assert.equal(mcpCommandMatches("garbled", [node, npmCli, "mcp"], true), false);
});

test("case is ignored on Windows only; a path with spaces still compares whole", () => {
  assert.equal(mcpCommandMatches(output(node.toLowerCase(), `${npmCli} mcp`), [node, npmCli, "mcp"], true), true);
  assert.equal(mcpCommandMatches(output("/Usr/bin/node", "/opt/cli.js mcp"), ["/usr/bin/node", "/opt/cli.js", "mcp"], false), false);
  const spaced = "/home/a/My Tools/markspot/dist/cli.js";
  assert.equal(mcpCommandMatches(output("/usr/bin/node", `${spaced} mcp`), ["/usr/bin/node", spaced, "mcp"], false), true);
});

test("with the plugin, the expected command is markspot mcp and the full paths no longer match", () => {
  const plugin = ["markspot", "mcp"];
  assert.equal(mcpCommandMatches(output("markspot", "mcp"), plugin, false), true);
  assert.equal(mcpCommandMatches(output(node, `${npmCli} mcp`), plugin, true), false);
  assert.equal(mcpCommandMatches(output("markspot", "mcp"), [node, npmCli, "mcp"], true), false);
});

test("only a Markspot plugin that is on in every project counts", () => {
  const plugin = { id: "markspot@markspot", version: "0.6.1", scope: "user", enabled: true };
  const list = (...plugins: object[]) => hasActivePlugin(JSON.stringify(plugins));
  assert.equal(list({ ...plugin, id: "other@market" }, plugin), true);
  assert.equal(list({ ...plugin, id: "markspot@fork" }), true, "another marketplace");
  assert.equal(list({ ...plugin, enabled: false }), false);
  assert.equal(list({ ...plugin, scope: "project" }), false);
  assert.equal(list({ ...plugin, id: "markspot-extras@market" }), false);
  assert.equal(list({}), false);
  for (const garbled of ["", "No plugins installed.", "{}", "null", "[null]"]) assert.equal(hasActivePlugin(garbled), false, garbled);
});
