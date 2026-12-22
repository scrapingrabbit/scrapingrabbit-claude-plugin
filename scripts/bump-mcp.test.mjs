// Run: node --test scripts/bump-mcp.test.mjs
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bump, MANIFESTS, SERVER_CONFIGS } from "./bump-mcp.mjs";

const repo = join(fileURLToPath(import.meta.url), "../..");
const json = (root, file) => JSON.parse(readFileSync(join(root, file), "utf8"));
const argsIn = (root) => SERVER_CONFIGS.map((file) => json(root, file).mcpServers.scrapingrabbit.args);
const versionsIn = (root) => MANIFESTS.map((file) => json(root, file).version);

function copyOfRepo(t) {
  const root = mkdtempSync(join(tmpdir(), "sr-plugin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of new Set([...SERVER_CONFIGS, ...MANIFESTS])) cpSync(join(repo, file), join(root, file), { recursive: true });
  return root;
}

test("both server configs pin the same exact version, and both manifests carry the same plugin version", () => {
  const [claude, codex] = argsIn(repo);
  assert.deepEqual(claude, codex);
  assert.equal(claude.length, 2);
  assert.match(claude[1], /^scrapingrabbit-mcp@\d+\.\d+\.\d+$/);
  assert.equal(...versionsIn(repo));
});

test("a newer version moves both pins and raises the plugin's patch version, and changes nothing else", (t) => {
  const root = copyOfRepo(t);
  const [major, minor, patch] = versionsIn(repo)[0].split(".").map(Number);
  const plugin = `${major}.${minor}.${patch + 1}`;
  assert.equal(bump(root, "999.0.10").plugin, plugin);
  assert.deepEqual(argsIn(root), [["-y", "scrapingrabbit-mcp@999.0.10"], ["-y", "scrapingrabbit-mcp@999.0.10"]]);
  assert.deepEqual(versionsIn(root), [plugin, plugin]);
  for (const file of new Set([...SERVER_CONFIGS, ...MANIFESTS])) {
    const [before, after] = [repo, root].map((r) => readFileSync(join(r, file), "utf8").split("\n"));
    assert.equal(after.length, before.length);
    const changed = after.filter((line, i) => line !== before[i]);
    assert.ok(changed.every((line) => /"version"|scrapingrabbit-mcp@/.test(line)), changed.join("\n"));
  }
});

test("the same or an older version changes nothing; numbers compare as numbers", (t) => {
  const root = copyOfRepo(t);
  assert.equal(bump(root, "0.0.1"), null);
  bump(root, "999.10.0");
  assert.equal(bump(root, "999.10.0"), null);
  assert.equal(bump(root, "999.9.0"), null);
});

test("anything but x.y.z is refused", (t) => {
  const root = copyOfRepo(t);
  for (const bad of ["latest", "", undefined, "^1.0.0", "1.0.0-beta.1", "1.0", "1.0.0\n", "1.0.0 --registry=https://x.test", "https://x.test/a.tgz"]) {
    assert.throws(() => bump(root, bad), /Not an x\.y\.z version/, String(bad));
  }
});

test("files that disagree on a version stop the bump", (t) => {
  for (const [file, pattern] of [["mcp.json", /@\d+\.\d+\.\d+/], [".codex-plugin/plugin.json", /"version": "/]]) {
    const root = copyOfRepo(t);
    const text = readFileSync(join(root, file), "utf8");
    writeFileSync(join(root, file), text.replace(pattern, (match) => `${match}9`));
    assert.throws(() => bump(root, "999.0.0"), /must be the same/, file);
  }
});
