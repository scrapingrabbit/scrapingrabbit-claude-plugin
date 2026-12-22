// Run: node --test scripts/propose-bump.test.mjs   (needs bash, git and jq)
//
// Runs propose-bump.sh and check-version.mjs on a copy of this repo with a local git remote, a local npm registry and a
// fake `gh` that keeps pull requests and issues in a file. Nothing leaves the machine.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { versionsOf } from "./bump-mcp.mjs";
import { attestation, integrityOf } from "./test-helpers.mjs";

const repo = join(fileURLToPath(import.meta.url), "../..");
const BRANCH = "bump/scrapingrabbit-mcp";

const FAKE_GH = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const file = process.env.GH_STATE, state = JSON.parse(readFileSync(file, "utf8")), args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const fields = () => Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "-f" ? [[a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]] : [])));
const print = (value) => process.stdout.write(args.includes("--jq") ? execFileSync("jq", ["-r", flag("--jq")], { input: JSON.stringify(value) }) : JSON.stringify(value));
const command = args.slice(0, 2).join(" ");
state.log.push(command);
if (command === "pr list") print(state.prs);
else if (command === "pr create") {
  if (state.refuse) { console.error("pull request create failed: GraphQL: " + state.refuse); process.exitCode = 1; }
  else { state.prs.push({ number: 50, isCrossRepository: false, title: flag("--title") }); console.log("https://github.test/pull/50"); }
} else if (command === "issue create") {
  state.issues.push({ number: 60, title: flag("--title"), body: flag("--body"), creator: "github-actions[bot]" });
  console.log("https://github.test/issues/60");
} else if (command === "issue close") state.issues = state.issues.filter((i) => i.number !== Number(args[2]));
else if (args.includes("POST")) {
  const number = Number(args.find((a) => a.startsWith("repos/")).match(/issues\\/(\\d+)\\/assignees$/)[1]);
  const item = [...state.prs, ...state.issues].find((i) => i.number === number);
  if (state.assign === "error") { console.error("gh: Validation Failed (HTTP 422)"); process.exitCode = 1; }
  // GitHub answers with the item unchanged when the login cannot be assigned.
  else { if (state.assign !== "ignored") item.assignee = fields()["assignees[]"]; print({ assignees: item.assignee ? [{ login: item.assignee }] : [] }); }
} else if (args.includes("PATCH")) {
  const [, kind, number] = args.find((a) => a.startsWith("repos/")).match(/(pulls|issues)\\/(\\d+)$/);
  const item = state[kind === "pulls" ? "prs" : "issues"].find((i) => i.number === Number(number));
  Object.assign(item, fields(), { edited: true });
  print({ html_url: "edited" });
} else if (args[0] === "api") {
  const creator = decodeURIComponent(args[1].match(/creator=([^&]+)/)[1]);
  print(state.issues.filter((i) => i.creator === creator));
} else throw new Error("unexpected gh " + args.join(" "));
writeFileSync(file, JSON.stringify(state));
`;

async function setup(t, { npmVersion = "999.0.0", workflow, ...state } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sr-propose-"));
  const registry = createServer((request, response) => {
    const version = request.url.split(/[@/]/).at(-1);
    const answer = request.url.startsWith("/-/") ? { attestations: [attestation(version, workflow)] } : { dist: { integrity: integrityOf(version) } };
    response.end(JSON.stringify(answer));
  });
  await new Promise((done) => registry.listen(0, "127.0.0.1", done));
  t.after(() => {
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const executable = (name, text) => {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  };
  executable("gh", FAKE_GH);
  executable("npm", `#!/bin/sh\necho ${npmVersion}\n`);
  const stateFile = join(dir, "gh.json");
  writeFileSync(stateFile, JSON.stringify({ prs: [], issues: [], log: [], ...state }));

  const main = join(dir, "main");
  const remote = join(dir, "remote.git");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_STATE: stateFile, GITHUB_REPOSITORY: "o/r", NPM_REGISTRY: `http://127.0.0.1:${registry.address().port}` };
  delete env.NODE_TEST_CONTEXT; // the script runs its own node --test
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.test", "-C", cwd, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  mkdirSync(main);
  for (const file of [".claude-plugin", ".codex-plugin", "mcp.json", "scripts"]) cpSync(join(repo, file), join(main, file), { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", remote]);
  git(main, "init", "-q", "-b", "main");
  git(main, "remote", "add", "origin", remote);
  const commit = () => {
    git(main, "add", "-A");
    git(main, "commit", "-qm", "main");
    git(main, "push", "-q", "origin", "main");
    return git(main, "rev-parse", "HEAD");
  };
  commit();
  const run = (command, args, cwd, extra) =>
    new Promise((done) => execFile(command, args, { cwd, env: { ...env, ...extra } }, (error, stdout, stderr) => done({ code: error?.code ?? 0, out: stdout + stderr })));
  let checkouts = 0;
  return {
    main,
    commit,
    git,
    remote,
    state: () => JSON.parse(readFileSync(stateFile, "utf8")),
    set: (change) => writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, "utf8")), ...change })),
    npm: (version) => executable("npm", `#!/bin/sh\necho ${version}\n`),
    /** One workflow run, on a fresh shallow checkout of main like actions/checkout makes. */
    propose: () => {
      const checkout = join(dir, `checkout-${++checkouts}`);
      git(dir, "clone", "-q", "--depth=1", "-b", "main", `file://${remote}`, checkout);
      return run("bash", ["scripts/propose-bump.sh"], checkout);
    },
    checkVersion: (base) => run("node", ["scripts/check-version.mjs", base], main),
    /** The versions on the pushed bump branch, or null. */
    proposed: () => {
      const checkout = join(dir, `branch-${++checkouts}`);
      try {
        git(dir, "clone", "-q", "-b", BRANCH, `file://${remote}`, checkout);
      } catch {
        return null;
      }
      return versionsOf(checkout);
    },
    head: () => git(remote, "rev-parse", BRANCH),
  };
}

const next = (version, by = 1) => version.replace(/\d+$/, (patch) => Number(patch) + by);
const REFUSED = "GitHub Actions is not permitted to create or approve pull requests (createPullRequest)";

function setPluginVersion(root, to) {
  const { plugin } = versionsOf(root);
  for (const file of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) {
    const path = join(root, file);
    writeFileSync(path, readFileSync(path, "utf8").replace(`"version": "${plugin}"`, `"version": "${to}"`));
  }
}

test("opens one pull request and leaves it alone while nothing changes", async (t) => {
  const s = await setup(t);
  const first = await s.propose();
  assert.equal(first.code, 0, first.out);
  assert.equal(s.proposed().pin, "999.0.0");
  const head = s.head();
  const second = await s.propose();
  assert.equal(second.code, 0, second.out);
  assert.equal(s.head(), head, "no new commit");
  assert.equal(s.state().log.filter((c) => c === "pr create").length, 1);
  assert.equal(s.state().issues.length, 0);
});

test("a release by hand that takes the proposed plugin version makes the next run propose a higher one", async (t) => {
  const s = await setup(t);
  await s.propose();
  const taken = s.proposed().plugin;
  setPluginVersion(s.main, taken);
  s.commit();
  const result = await s.propose();
  assert.equal(result.code, 0, result.out);
  assert.deepEqual(s.proposed(), { pin: "999.0.0", plugin: next(taken) });
  assert.equal(s.git(s.remote, "rev-parse", `${BRANCH}^`), s.git(s.main, "rev-parse", "HEAD"));
  assert.equal(s.state().prs.length, 1);
});

test("the version check fails when a new pin lands under the plugin version main already had", async (t) => {
  const s = await setup(t);
  await s.propose();
  const taken = s.proposed().plugin;
  setPluginVersion(s.main, taken);
  const base = s.commit();
  assert.equal((await s.checkVersion(base)).code, 0);
  // Merging the old bump branch right after that: git sees no conflict, because both sides have the same version.
  s.git(s.main, "fetch", "-q", "origin", BRANCH);
  s.git(s.main, "merge", "-q", "--no-edit", "FETCH_HEAD");
  const bad = await s.checkVersion(base);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /installed plugins will not update/);
  setPluginVersion(s.main, next(taken));
  assert.equal((await s.checkVersion(base)).code, 0);
});

test("when Actions may not open pull requests, one issue links the branch, follows new versions, and closes after the merge", async (t) => {
  const s = await setup(t, { refuse: REFUSED, issues: [{ number: 7, title: "The pinned scrapingrabbit-mcp is out of date", body: "x", creator: "stranger" }] });
  const first = await s.propose();
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /::warning::scrapingrabbit-mcp 999\.0\.0 is not pinned yet.*issues\/60/);
  const issue = () => s.state().issues.find((i) => i.number === 60);
  assert.match(issue().body, /github\.com\/o\/r\/compare\/main\.\.\.bump\/scrapingrabbit-mcp/);
  assert.equal(s.proposed().pin, "999.0.0");

  s.npm("999.0.1");
  await s.propose();
  assert.match(issue().body, /999\.0\.1/);
  assert.equal(s.state().log.filter((c) => c === "issue create").length, 1);

  s.git(s.main, "fetch", "-q", "origin", BRANCH);
  s.git(s.main, "merge", "-q", "--ff-only", "FETCH_HEAD");
  s.git(s.main, "push", "-q", "origin", "main");
  await s.propose();
  assert.deepEqual(s.state().issues.map((i) => [i.number, i.body]), [[7, "x"]], "ours is closed, a stranger's is untouched");
});

test("the pull request and the issue are assigned to the owner, who does not watch the repo", async (t) => {
  const pr = await setup(t);
  assert.equal((await pr.propose()).code, 0);
  assert.equal(pr.state().prs[0].assignee, "pushkarsingh32");
  const issue = await setup(t, { refuse: REFUSED });
  assert.equal((await issue.propose()).code, 0);
  assert.equal(issue.state().issues[0].assignee, "pushkarsingh32");
});

test("when assigning fails, the pull request or issue still exists once, and the next run assigns it", async (t) => {
  for (const [kind, refuse] of [["prs", undefined], ["issues", REFUSED]]) {
    for (const assign of ["error", "ignored"]) {
      const s = await setup(t, { refuse, assign });
      const result = await s.propose();
      assert.equal(result.code, 0, result.out);
      assert.match(result.out, /::warning::Could not assign #\d+ to pushkarsingh32/);
      s.set({ assign: undefined });
      await s.propose();
      assert.deepEqual(s.state()[kind].map((item) => item.assignee), ["pushkarsingh32"], `${kind} ${assign}`);
    }
  }
});

test("any other pull request error fails the run", async (t) => {
  const s = await setup(t, { refuse: "Something went wrong" });
  assert.equal((await s.propose()).code, 1);
  assert.equal(s.state().issues.length, 0);
});

test("a fork's pull request from a branch of the same name is not touched", async (t) => {
  const s = await setup(t, { prs: [{ number: 9, isCrossRepository: true, title: "not ours" }] });
  await s.propose();
  assert.deepEqual(s.state().prs.map((pr) => [pr.number, pr.title]), [[9, "not ours"], [50, "Pin scrapingrabbit-mcp 999.0.0"]]);
});

test("a package built from another repo is not proposed", async (t) => {
  const s = await setup(t, { workflow: { repository: "https://github.com/someone/scrapingrabbit-mcp" } });
  const result = await s.propose();
  assert.equal(result.code, 1);
  assert.match(result.out, /::error::.*it was built from https:\/\/github\.com\/someone/);
  assert.equal(s.proposed(), null);
  assert.deepEqual(s.state().log, []);
});

test("nothing happens when the pin is current", async (t) => {
  const s = await setup(t, { npmVersion: versionsOf(repo).pin });
  const result = await s.propose();
  assert.equal(result.code, 0, result.out);
  assert.equal(s.proposed(), null);
});
