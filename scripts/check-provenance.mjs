// Run: node scripts/check-provenance.mjs <version>
//
// Exits 1 unless npm's provenance for scrapingrabbit-mcp@<version> says it was built by our own release workflow, for
// exactly the file npm serves. A package published with a stolen token has no provenance, or names another repo.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "scrapingrabbit-mcp";
const REPOSITORY = "https://github.com/scrapingrabbit/scrapingrabbit-mcp";
const WORKFLOW = ".github/workflows/publish.yml";
const REGISTRY = process.env.NPM_REGISTRY ?? "https://registry.npmjs.org";

/** What is wrong with the provenance, or null. `integrity` is the sha512 value npm lists for the version. */
export function provenanceProblem(attestations, version, integrity) {
  const slsa = attestations.find((entry) => entry.predicateType === "https://slsa.dev/provenance/v1");
  if (!slsa) return "it has no provenance";
  const statement = JSON.parse(Buffer.from(slsa.bundle.dsseEnvelope.payload, "base64").toString("utf8"));
  const { repository, path } = statement.predicate?.buildDefinition?.externalParameters?.workflow ?? {};
  if (repository !== REPOSITORY) return `it was built from ${repository}, not ${REPOSITORY}`;
  if (path !== WORKFLOW) return `it was built by ${path}, not ${WORKFLOW}`;
  const sha512 = `sha512-${Buffer.from(statement.subject?.[0]?.digest?.sha512 ?? "", "hex").toString("base64")}`;
  if (statement.subject?.[0]?.name !== `pkg:npm/${PACKAGE}@${version}` || sha512 !== integrity) {
    return "its provenance is for a different file";
  }
  return null;
}

async function getJson(path) {
  const response = await fetch(`${REGISTRY}${path}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${path}`);
  return response.json();
}

async function main(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error(`Not an x.y.z version: ${version}`);
  const manifest = await getJson(`/${PACKAGE}/${version}`);
  if (!manifest) throw new Error(`npm has no ${PACKAGE}@${version}`);
  const answer = await getJson(`/-/npm/v1/attestations/${PACKAGE}@${version}`);
  const problem = provenanceProblem(answer?.attestations ?? [], version, manifest.dist.integrity);
  if (problem) throw new Error(`${PACKAGE}@${version} is refused: ${problem}`);
  console.log(`${PACKAGE}@${version} was built by ${REPOSITORY}/${WORKFLOW}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(process.argv[2]).catch((error) => {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  });
}
