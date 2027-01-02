// Prints the GitHub release notes of a version: its section of CHANGELOG.md.
// Stops when the tag is not the version of package.json, so that nothing is published under another number.
// Run: node scripts/release-notes.ts [tag]   (default: the tag of the version in package.json)

import { readFileSync } from "node:fs";

/** @throws when the tag is not `v<version>`, or when the changelog has no text for this version. */
export function releaseNotes(tag: string, version: string, changelog: string): string {
  if (tag !== `v${version}`) throw new Error(`the tag ${tag} does not match package.json ${version}`);
  const section = changelog.split(/^## /m).find((text) => text.startsWith(`${version} (`));
  const notes = section?.slice(section.indexOf("\n")).trim();
  if (!notes) throw new Error(`CHANGELOG.md says nothing of "## ${version} (<date>)"`);
  return `The local program is on npm: \`npm install -g markspot@${version}\`, then \`markspot install\`. \`markspot-${version}.zip\` is the package for the Chrome Web Store, which may still serve an older extension.\n\n${notes}\n`;
}

if (import.meta.main) {
  const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
  process.stdout.write(releaseNotes(process.argv[2] ?? `v${version}`, version, readFileSync("CHANGELOG.md", "utf8")));
}
