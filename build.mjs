// Builds dist/cli.js (Node) and the extension.
//   node build.mjs                 full extension in extension/dist/ (native host)
//   node build.mjs --trial [dir]   full trial extension in dir (default ~/markspot-trial),
//                                  without the native host: the notes stay in the browser
//   node build.mjs --out <dir>     full extension (with the native host) in dir, for example the
//                                  folder already loaded in a browser: "Reload" is enough and
//                                  the trial's notes go to the local program
//   node build.mjs --store         Chrome Web Store package: store/markspot-<version>.zip,
//                                  manifest without "key" (the store refuses it)
// The extension's ID is computed here from the public key in the manifest.

import { copyFile, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { build, transform } from "esbuild";
import { extensionIdFromKey } from "./src/cli/extension-id.ts";

const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));

const trialIndex = process.argv.indexOf("--trial");
const trial = trialIndex !== -1;
const outIndex = process.argv.indexOf("--out");
const outDir = outIndex !== -1 ? process.argv[outIndex + 1] : undefined;
if (outIndex !== -1 && !outDir) throw new Error("--out needs a folder");
const store = process.argv.includes("--store");
const storeDir = resolve("store", `markspot-${pkg.version}`);
const extensionRoot = trial
  ? resolve(process.argv[trialIndex + 1] ?? join(homedir(), "markspot-trial"))
  : store
    ? storeDir
    : outDir
      ? resolve(outDir)
      : "extension";

const extensionId = extensionIdFromKey(manifest.key);

// Chrome accepts only digits in "version": a prerelease (0.4.0-beta.0) keeps 0.4.0 there
// and puts the full version in "version_name".
const [release, prerelease] = pkg.version.split("-");
if (manifest.version !== release || (manifest.version_name ?? manifest.version) !== pkg.version) {
  throw new Error(
    `extension/manifest.json version ${manifest.version} (version_name ${manifest.version_name ?? "none"}) does not match package.json ${pkg.version}`,
  );
}
if (store && prerelease) throw new Error(`the Chrome Web Store gets releases only, not ${pkg.version}`);

const define = {
  __MARKSPOT_EXTENSION_ID__: JSON.stringify(extensionId),
  __MARKSPOT_VERSION__: JSON.stringify(pkg.version),
  __MARKSPOT_NATIVE__: JSON.stringify(!trial),
};

if (store) await rm(storeDir, { recursive: true, force: true });

if (!trial && !store) {
  await build({
    entryPoints: ["src/cli/cli.ts"],
    outfile: "dist/cli.js",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    minify: true,
    banner: { js: "#!/usr/bin/env node" },
    alias: { "@modelcontextprotocol/server/_shims": "./src/mcp/sdk-shims.ts" },
    define,
  });
}

const dist = join(extensionRoot, "dist");
/** A style sheet imported by a script is its minified text. */
const cssText = {
  name: "css-text",
  setup(build) {
    build.onLoad({ filter: /\.css$/ }, async ({ path }) => ({
      contents: (await transform(await readFile(path, "utf8"), { loader: "css", minify: true, target: "chrome130" })).code,
      loader: "text",
    }));
  },
};
const browser = { bundle: true, minify: true, platform: "browser", target: "chrome130", define, plugins: [cssText] };
/** The hook as a function is a file of its own, written below: the background imports it as it is. */
const hookFile = {
  name: "hook-file",
  setup(build) {
    build.onResolve({ filter: /\/page-hook-func\.js$/ }, () => ({ path: "./page-hook-func.js", external: true }));
  },
};
// The pages and the background share their common code.
const { metafile } = await build({
  ...browser,
  entryPoints: ["background", "export", "setup", "options"].map((name) => `extension/src/${name}.ts`),
  plugins: [cssText, hookFile],
  outdir: dist,
  format: "esm",
  splitting: true,
  chunkNames: "shared-[hash]",
  metafile: true,
});
// A shared file whose content changed has a new name: the old one goes, once the new one is there.
const written = new Set(Object.keys(metafile.outputs).map((path) => basename(path)));
for (const file of await readdir(dist)) if (/^shared-[A-Z\d]{8}\.js$/.test(file) && !written.has(file)) await rm(join(dist, file));
await build({ ...browser, entryPoints: ["extension/src/overlay/overlay.ts"], outfile: join(dist, "overlay.js"), format: "iife" });
// The hook reads its key in the variable markspotReadKey of the text around it. On Alt+C it is a function that the
// background imports and that Chrome runs in the page with the key as its argument: the extension makes the key,
// and no function of the page carries it. It returns the key when it kept it.
// Both files start in strict mode, before anything else: otherwise the page could read the key in the arguments of a running function.
const hook = await build({ ...browser, entryPoints: ["extension/src/page-hook.ts"], outfile: join(dist, "page-hook.js"), format: "iife", write: false });
await writeFile(join(dist, "page-hook-func.js"), `export function pageHook(markspotReadKey) {\n"use strict";\n${hook.outputFiles[0].text}return markspotReadKey;\n}\n`);
// Before the scripts of the page, the hook makes its key itself and nobody else hears it: page-key.ts, in the extension's world, listens.
await build({ ...browser, entryPoints: ["extension/src/page-hook.ts"], outfile: join(dist, "page-hook-load.js"), format: "iife", banner: { js: '(() => { "use strict"; let markspotReadKey;' }, footer: { js: 'if (markspotReadKey) dispatchEvent(new CustomEvent("markspotReadKey", { detail: markspotReadKey.join(".") })); })();' } });
await build({ ...browser, entryPoints: ["extension/src/page-key.ts"], outfile: join(dist, "page-key.js"), format: "iife" });
await build({ ...browser, entryPoints: ["extension/src/compose-frame.ts"], outfile: join(dist, "compose-frame.js"), format: "iife" });
for (const page of ["export.html", "export.css", "setup.html", "setup.css", "options.html", "options.css", "compose-frame.html", "compose-frame.css"]) await copyFile(join("extension/src", page), join(dist, page));

await mkdir(join(dist, "fonts"), { recursive: true });
for (const weight of [400, 700]) {
  await copyFile(
    `node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-${weight}-normal.woff2`,
    join(dist, "fonts", `atkinson-${weight}.woff2`),
  );
}
// The SIL OFL license requires its text to come with every copy of the fonts.
await copyFile("node_modules/@fontsource/atkinson-hyperlegible/LICENSE", join(dist, "fonts", "OFL.txt"));

// The manifest has default_locale and icons: Chrome refuses to load the extension without them.
if (extensionRoot !== "extension") {
  await cp("extension/_locales", join(extensionRoot, "_locales"), { recursive: true });
  await mkdir(join(extensionRoot, "icons"), { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    await copyFile(`extension/icons/icon-${size}.png`, join(extensionRoot, "icons", `icon-${size}.png`));
  }
}

if (outDir && !trial) {
  await writeFile(join(extensionRoot, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

if (store) {
  const { key: _key, ...storeManifest } = manifest;
  await writeFile(join(extensionRoot, "manifest.json"), JSON.stringify(storeManifest, null, 2) + "\n");
  await writeFile(`${storeDir}.zip`, await zip(extensionRoot));
}

if (trial) {
  const trialManifest = {
    ...manifest,
    name: "Markspot (trial)",
    permissions: manifest.permissions.filter((p) => p !== "nativeMessaging"),
  };
  await writeFile(join(extensionRoot, "manifest.json"), JSON.stringify(trialManifest, null, 2) + "\n");
}

const where = trial
  ? ` (trial, in ${extensionRoot})`
  : store
    ? ` (Chrome Web Store package ${storeDir}.zip)`
    : outDir
      ? ` (in ${extensionRoot})`
      : "";
console.log(`built markspot ${pkg.version}${where}, extension id ${extensionId}`);

/** Minimal ZIP (deflate, no dependency) of the files in dir, with paths relative to dir. */
async function zip(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(relative(dir, file).split("\\").join("/"));
    const data = await readFile(file);
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    // Fixed DOS date (January 1, 2026): the same content gives the same ZIP.
    const time = 0;
    const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
