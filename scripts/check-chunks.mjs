// Runs after `vite build`. No built script may import another one that imports it back, directly or through others: what
// the first one runs at once can then use something that is not there yet, and the app opens as an empty window. The dev
// server and the unit tests never bundle, so they cannot show it.
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../dist/assets/", import.meta.url);
const imports = new Map();
for (const file of readdirSync(dir)) {
  if (!file.endsWith(".js")) continue;
  const code = readFileSync(new URL(file, dir), "utf8");
  // Static imports only, which stand at the start of a file; import() waits until the app runs.
  const head = /^(?:import(?:[^"'`;()]*from)?["'][^"']+["'];?)*/.exec(code)?.[0] ?? "";
  imports.set(file, [...head.matchAll(/["']\.\/([^"']+)["']/g)].map((m) => m[1]));
}

const done = new Set();
function circle(file, path = []) {
  const at = path.indexOf(file);
  if (at >= 0) return [...path.slice(at), file];
  if (done.has(file)) return null;
  for (const next of imports.get(file) ?? []) {
    const found = circle(next, [...path, file]);
    if (found) return found;
  }
  done.add(file);
  return null;
}

for (const file of imports.keys()) {
  const found = circle(file);
  if (!found) continue;
  console.error(`Built scripts import each other in a circle, so the app may not start:\n  ${found.join("\n  ")}`);
  process.exit(1);
}
if (![...imports.values()].some((list) => list.length > 0)) {
  console.error("No imports found in dist/assets, so there was nothing to check.");
  process.exit(1);
}
console.log(`Checked ${imports.size} built scripts: none import each other in a circle.`);
