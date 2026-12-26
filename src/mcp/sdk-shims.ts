// Takes the place of the MCP SDK's own "_shims" in dist/cli.js (alias in build.mjs). The original brings ajv,
// a quarter of the program, to check the forms a server shows to the person (elicitation). Markspot shows none.

export { default as process } from "node:process";

export class DefaultJsonSchemaValidator {
  getValidator(): never {
    throw new Error("Markspot is built without a JSON Schema validator: see src/mcp/sdk-shims.ts");
  }
}
