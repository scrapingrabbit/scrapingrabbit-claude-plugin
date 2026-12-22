// Run: node scripts/bump-mcp.mjs <version>
//
// Pins scrapingrabbit-mcp to <version> in both server configs and raises the plugin's own patch version, because
// Claude Code and Codex only fetch a plugin update when its version changes. Does nothing if <version> is not newer.
// .github/workflows/bump-mcp.yml runs it after each npm release.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SERVER_CONFIGS = [".claude-plugin/plugin.json", "mcp.json"];
export const MANIFESTS = [".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];
const VERSION = /^\d+\.\d+\.\d+$/;

const read = (root, file) => readFileSync(join(root, file), "utf8");
const pinIn = (text) => text.match(/"scrapingrabbit-mcp@([^"]*)"/)?.[1];
const versionIn = (text) => JSON.parse(text).version;

/** Positive when a is newer than b. Both are plain x.y.z versions. */
function compare(a, b) {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  const i = left.findIndex((part, index) => part !== right[index]);
  return i === -1 ? 0 : left[i] - right[i];
}

/** Returns { from, to, plugin } after a bump, or null when the pin is already at that version or newer. */
export function bump(root, to) {
  // The version ends up in a command users run, so only x.y.z is accepted (no tags, ranges or URLs).
  if (!VERSION.test(to ?? "")) throw new Error(`Not an x.y.z version: ${to}`);
  const from = pinIn(read(root, SERVER_CONFIGS[0]));
  if (compare(to, from) <= 0) return null;
  const old = versionIn(read(root, MANIFESTS[0]));
  const [major, minor, patch] = old.split(".").map(Number);
  const plugin = `${major}.${minor}.${patch + 1}`;
  for (const file of new Set([...SERVER_CONFIGS, ...MANIFESTS])) {
    // Text replacement keeps the files' formatting, so the pull request shows only the changed lines.
    const text = read(root, file)
      .replace(`"scrapingrabbit-mcp@${from}"`, `"scrapingrabbit-mcp@${to}"`)
      .replace(`"version": "${old}"`, `"version": "${plugin}"`);
    writeFileSync(join(root, file), text);
  }
  return { from, to, plugin };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = bump(join(fileURLToPath(import.meta.url), "../.."), process.argv[2]);
  console.log(result ? `scrapingrabbit-mcp ${result.from} -> ${result.to}, plugin ${result.plugin}` : "The pin is already up to date.");
}
