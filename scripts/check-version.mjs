// Run: node scripts/check-version.mjs <base-commit>
//
// Exits 1 when the pinned server changed since <base-commit> but the plugin version did not. Installed plugins only
// update when the version changes, so such a pin would never reach users.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MANIFESTS, SERVER_CONFIGS, versionsOf } from "./bump-mcp.mjs";

const repo = process.env.PLUGIN_ROOT ?? join(fileURLToPath(import.meta.url), "../..");
const base = process.argv[2];
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error(`Not a full commit id: ${base}`);

const root = mkdtempSync(join(tmpdir(), "sr-base-"));
try {
  for (const file of new Set([...SERVER_CONFIGS, ...MANIFESTS])) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), execFileSync("git", ["-C", repo, "show", `${base}:${file}`]));
  }
  // The commit that introduces the pin has a base with @latest in it, which has no version to compare.
  const before = /@latest"/.test(execFileSync("git", ["-C", repo, "show", `${base}:mcp.json`], { encoding: "utf8" })) ? null : versionsOf(root);
  const now = versionsOf(repo);
  if (before && before.pin !== now.pin && before.plugin === now.plugin) {
    console.error(`::error::The pin moved from ${before.pin} to ${now.pin} but the plugin version is still ${now.plugin}, so installed plugins will not update. Raise "version" in ${MANIFESTS.join(" and ")}.`);
    process.exitCode = 1;
  } else {
    console.log(`pin ${now.pin}, plugin ${now.plugin}: fine`);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
