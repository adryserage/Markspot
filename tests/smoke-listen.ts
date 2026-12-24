// Essai de `markspot listen` construit : un envoi déposé pendant l'attente le fait sortir
// avec la note ; sans envoi, il sort au délai avec le code 2.
// Lancer : npm run build && node tests/smoke-listen.ts

import { strict as assert } from "node:assert";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { currentPlatform, pathsFor } from "../src/core/paths.ts";
import { LOCAL_SCOPE, STYLE_PROPS, type NewAnnotation } from "../src/core/model.ts";
import { NewAnnotationSchema } from "../src/core/schema.ts";
import { projectOf } from "../src/store/dispatch.ts";
import { openHostStore } from "../src/store/store.ts";

function run(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["dist/cli.js", ...args], { env });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.on("exit", (code) => resolve({ code, out }));
  });
}

const home = await mkdtemp(join(tmpdir(), "markspot-listen-"));
try {
  const dataDir = join(home, "data");
  // LOCALAPPDATA sert sous Windows, XDG ailleurs : rien ne touche les vraies notes.
  const env = { ...process.env, HOME: home, LOCALAPPDATA: join(home, "local"), XDG_CONFIG_HOME: join(home, ".config"), MARKSPOT_BYPASS: "0", XDG_DATA_HOME: join(home, "share") };
  const paths = pathsFor(currentPlatform(), env, home);
  await mkdir(paths.configDir, { recursive: true });
  await writeFile(join(paths.configDir, "config.json"), JSON.stringify({ dataDir }));
  // La clé d'envoi du poste factice : le processus lancé la lit, le store de l'essai aussi.
  const dispatchKey = randomBytes(32);
  await mkdir(dirname(paths.keyFile), { recursive: true });
  await writeFile(paths.keyFile, dispatchKey.toString("base64"));

  const store = await openHostStore({ dataDir, scope: LOCAL_SCOPE, dispatchKey });
  const rect = { x: 1, y: 2, width: 3, height: 4 };
  const note = NewAnnotationSchema.parse({
    id: "01JD8000000000000000000009",
    scope: "local",
    createdAt: "2026-11-12T08:15:00.000Z",
    author: { kind: "user", id: "local", name: "local" },
    source: { kind: "extension", trust: "owner" },
    page: { url: "http://localhost:3000/prix", title: "Prix" },
    mark: {
      kind: "element",
      anchor: { selector: "#acheter", tag: "button", role: null, text: "Acheter", attributes: {}, styles: Object.fromEntries(STYLE_PROPS.map((p) => [p, ""])) },
      rect,
      rectInAnchor: rect,
    },
    viewport: { width: 1000, height: 800, devicePixelRatio: 1, scrollX: 0, scrollY: 0 },
    comment: "Le bouton déborde",
    captures: { zone: { rect, width: 3, height: 4 }, context: { rect, width: 10, height: 8 } },
  }) as unknown as NewAnnotation;
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await store.create(note, { zone: png, context: png });

  // Deux projets écoutent : l'envoi visé « b » ne réveille que « b ».
  const a = run(["listen", "--name", "a", "--timeout", "8"], env);
  const listening = run(["listen", "--name", "b", "--url", "http://localhost:3000", "--timeout", "30"], env);
  // Attendre les deux annonces, pas un délai fixe : sur un poste chargé, Node met plus de 1,5 s à partir.
  const began = Date.now();
  while ((await store.listeners("http://localhost:3000/prix")).length < 2 && Date.now() - began < 6000) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const unchosen = await store.send([note.id], "http://localhost:3000/prix");
  assert.equal(unchosen.kind, "choose", "two projects listen: the page must choose");
  const sent = await store.send([note.id], "http://localhost:3000/prix", "b");
  assert.deepEqual(sent, { kind: "sent", to: "b", host: hostname(), dir: projectOf("b", process.cwd()).dir, listening: 1 });
  const got = await listening;
  assert.equal((await a).code, 2, "project a never receives a dispatch aimed at b");
  assert.equal(got.code, 0, got.out);
  assert.match(got.out, /01JD8000000000000000000009/);
  assert.match(got.out, /Le bouton déborde/);
  assert.doesNotMatch(got.out, /#acheter|\/prix/, "no page data in the summary");

  const quiet = await run(["listen", "--timeout", "5"], env);
  assert.equal(quiet.code, 2);
  console.error("listen smoke test passed");
} finally {
  await rm(home, { recursive: true, force: true });
}
