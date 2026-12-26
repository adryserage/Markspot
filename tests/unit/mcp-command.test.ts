import assert from "node:assert/strict";
import { test } from "node:test";
import { codexServerMatches, codexSettings, codexTable, hasActivePlugin, mcpCommandMatches, registeredMcpCommand, withoutBlock } from "../../src/cli/install.ts";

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

test("Codex: the server matches with its command, its arguments, a timeout longer than a wait and the same folders", () => {
  const command = ["/usr/bin/node", "/a b/cli.js", "mcp", "--agent", "codex"];
  // Output of `codex mcp get markspot --json` (codex-cli 0.180.0).
  const shown = (changes: object = {}, transport: object = {}) =>
    JSON.stringify({ name: "markspot", enabled: true, disabled_reason: null, transport: { type: "stdio", command: command[0], args: command.slice(1), env: null, env_vars: [], cwd: null, ...transport }, startup_timeout_sec: null, tool_timeout_sec: 660.0, ...changes });
  const matches = (output: string, env: NodeJS.ProcessEnv = {}, platform: "linux" | "win32" = "linux") => codexServerMatches(output, command, env, platform, "/home/a");
  assert.equal(matches(shown()), true);
  assert.equal(matches(shown({ tool_timeout_sec: 900 })), true, "a longer one is the person's choice");
  for (const wrong of [shown({ tool_timeout_sec: null }), shown({ tool_timeout_sec: 60 }), shown({ enabled: false }), shown({}, { args: ["/a", "b/cli.js", "mcp", "--agent", "codex"] }), shown({}, { command: "/USR/bin/node" }), "", "{}", "null"]) {
    assert.equal(matches(wrong), false, wrong);
  }
  assert.equal(matches(shown({}, { command: "/USR/bin/node" }), {}, "win32"), true, "Windows ignores case");
  // The variables: what counts is the folder they lead to.
  const here = shown({}, { env: { XDG_DATA_HOME: "/data", MINE: "1" } });
  assert.equal(matches(here, { XDG_DATA_HOME: "/data" }), true);
  assert.equal(matches(here, { XDG_DATA_HOME: "/new" }), false);
  assert.equal(matches(here), false, "the variable went away");
  assert.equal(matches(shown(), { XDG_DATA_HOME: "/data" }), false);
  assert.equal(matches(shown(), { XDG_DATA_HOME: "/home/a/.local/share" }), true, "the default folder, said or not");
  assert.equal(matches(shown(), { CODEX_HOME: "/profile" }), false);
});

test("Codex: what is added to config.toml comes out to the byte, or not at all", () => {
  const block = `\n\n${codexTable(["C:\\node.exe", 'a "b".js', "mcp"], { XDG_DATA_HOME: "/é", CODEX_HOME: undefined })}`;
  assert.equal(block, '\n\n[mcp_servers.markspot]\ntool_timeout_sec = 660\ncommand = "C:\\\\node.exe"\nargs = ["a \\"b\\".js","mcp"]\n\n[mcp_servers.markspot.env]\nXDG_DATA_HOME = "/é"\n');
  for (const mine of ["", 'model = "x"', "a = 1\r\n# c\r\n", 'x = """\n[mcp_servers.markspot]\n"""']) assert.equal(withoutBlock(mine + block, block), mine);
  assert.equal(withoutBlock(`a = 1${block}[mine]\n`, block), "a = 1\n[mine]\n", "a table added after stays on its own line");
  assert.equal(withoutBlock("a = 1", block), null);
  assert.equal(withoutBlock(block + block, block), null, "in doubt, nothing is cut");
  // Before Codex takes the whole table away: our settings in another layout, some of them gone, or something of the person's?
  const same = (toml: string) => codexSettings(toml).every((line) => codexSettings(block).includes(line));
  const [head, env] = block.split("\n[mcp_servers.markspot.env]\n") as [string, string];
  const lines = head.trim().split("\n");
  for (const layout of [block, head, "", `x = """\n[mcp_servers.markspot]\n"""\nmodel = 1\ny = '''\n[mcp_servers.markspot.env]\n'''\nz = 2\n${block}`, `[other]\nx = 1\r\n[mcp_servers.markspot.env]\r\n  ${env.replace(" = ", "=")}\r\n[ mcp_servers . "markspot" ]\n${lines.slice(1).reverse().join("\n\n")}\n[mine]\nEXTRA = 1\n`]) assert.equal(same(layout), true, layout);
  for (const changed of [`${block}EXTRA = "1"\n`, `${block}# mine\n`, `${block}[mcp_servers.markspot.tools.x]\n`, block.replace("660", "661"), block.replace("660\n", '660\ndefault_tools_approval_mode = "approve"\n'), block.replace("660", "660 # mine"), `${block}EXTRA = """\n[mine]\n"""\n`, block.replace(".markspot]", ".markspot] # mine"), block.replace("[", "# mine\n\n["), `# say """\n${block}EXTRA = "1"\n# """\n`]) assert.equal(same(changed), false, changed);
  assert.deepEqual(codexSettings('[mcp_servers]\nmarkspot.command = "x"\n'), [], "no table of ours: nothing here can be checked");
  // A key written after the block belongs to our table: cut alone, it would move into the table before.
  for (const added of ['EXTRA = "1"\n', '\n# mine\r\n  EXTRA = "1"\n[mine]\n']) assert.equal(withoutBlock(`[other]\n${block}${added}`, block), null, added);
  for (const after of ["\n# mine\n", "  # mine\n\n[mine]\nEXTRA = 1\n", "\n[[mine]]\n"]) assert.equal(withoutBlock(`a = 1\n${block}${after}`, block), `a = 1\n${after}`, after);
});
