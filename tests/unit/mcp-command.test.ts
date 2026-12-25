import assert from "node:assert/strict";
import { test } from "node:test";
import { codexServerMatches, hasActivePlugin, mcpCommandMatches, registeredMcpCommand, withToolTimeout } from "../../src/cli/install.ts";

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

test("Codex: the server matches with its command, its arguments and a timeout longer than a wait", () => {
  const command = ["/usr/bin/node", "/a b/cli.js", "mcp", "--agent", "codex"];
  // Output of `codex mcp get markspot --json` (codex-cli 0.180.0).
  const shown = (changes: object = {}, transport: object = {}) =>
    JSON.stringify({ name: "markspot", enabled: true, disabled_reason: null, transport: { type: "stdio", command: command[0], args: command.slice(1), env: null, env_vars: [], cwd: null, ...transport }, startup_timeout_sec: null, tool_timeout_sec: 660.0, ...changes });
  assert.equal(codexServerMatches(shown(), command, false), true);
  assert.equal(codexServerMatches(shown({ tool_timeout_sec: 900 }), command, false), true, "a longer one is the person's choice");
  for (const wrong of [shown({ tool_timeout_sec: null }), shown({ tool_timeout_sec: 60 }), shown({ enabled: false }), shown({}, { args: ["/a", "b/cli.js", "mcp", "--agent", "codex"] }), shown({}, { command: "/USR/bin/node" }), "", "{}", "null"]) {
    assert.equal(codexServerMatches(wrong, command, false), false, wrong);
  }
  assert.equal(codexServerMatches(shown({}, { command: "/USR/bin/node" }), command, true), true, "Windows ignores case");
});

test("Codex: the timeout goes in the table of Markspot only", () => {
  const toml = '[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.markspot]\ncommand = "node"\n\n[mcp_servers.markspot.env]\nA = "b"\n';
  assert.equal(withToolTimeout(toml), toml.replace("[mcp_servers.markspot]\n", "[mcp_servers.markspot]\ntool_timeout_sec = 660\n"));
  assert.match(withToolTimeout("[mcp_servers.markspot]\r\ncommand = 1\r\n")!, /^\[mcp_servers\.markspot\]\r?\ntool_timeout_sec = 660\r\ncommand/);
  assert.equal(withToolTimeout("[mcp_servers.other]\n"), null);
});
