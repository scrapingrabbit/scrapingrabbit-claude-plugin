// Run: node --test scripts/check-provenance.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { provenanceProblem } from "./check-provenance.mjs";
import { attestation, integrityOf } from "./test-helpers.mjs";

const VERSION = "999.0.0";
const problem = (overrides) => provenanceProblem([attestation(VERSION, overrides)], VERSION, integrityOf(VERSION));

test("our own release workflow is accepted", () => assert.equal(problem(), null));
test("no provenance is refused", () => assert.match(provenanceProblem([], VERSION, integrityOf(VERSION)), /no provenance/));
test("another repo is refused, also one whose name starts like ours", () => {
  for (const repository of ["https://github.com/someone/scrapingrabbit-mcp", "https://github.com/scrapingrabbit/scrapingrabbit-mcp-x", undefined]) {
    assert.match(problem({ repository }), /it was built from/, String(repository));
  }
});
test("another workflow in our repo is refused", () => assert.match(problem({ path: ".github/workflows/other.yml" }), /it was built by/));
test("provenance of another file or version is refused", () => {
  assert.match(provenanceProblem([attestation(VERSION)], VERSION, integrityOf("other")), /different file/);
  assert.match(provenanceProblem([attestation(VERSION)], "999.0.1", integrityOf(VERSION)), /different file/);
});
