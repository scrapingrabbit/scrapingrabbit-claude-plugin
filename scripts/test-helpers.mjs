// Made-up npm answers for the tests: a version's integrity value and its provenance.
import { createHash } from "node:crypto";

const digest = (version, encoding) => createHash("sha512").update(version).digest(encoding);
export const integrityOf = (version) => `sha512-${digest(version, "base64")}`;

export function attestation(version, workflow = {}) {
  const statement = {
    subject: [{ name: `pkg:npm/scrapingrabbit-mcp@${version}`, digest: { sha512: digest(version, "hex") } }],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: { repository: "https://github.com/scrapingrabbit/scrapingrabbit-mcp", path: ".github/workflows/publish.yml", ...workflow },
        },
      },
    },
  };
  const payload = Buffer.from(JSON.stringify(statement)).toString("base64");
  return { predicateType: "https://slsa.dev/provenance/v1", bundle: { dsseEnvelope: { payload } } };
}
