/**
 * Build dist/ once, before any test file runs. Two suites need the compiled package (the importer test packs it,
 * the Workers-runtime test bundles it). Each used to run `tsc` in its own beforeAll; running in parallel, one could
 * rewrite dist/ while the other's `npm pack` was reading it, and CI failed with "npm error encountered unexpected
 * EOF" (seen on Node 20, 2026-11-25 and 2026-12-04). One build here, before the workers start, removes that race.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export default function setup(): void {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  execFileSync("npx", ["tsc"], { cwd: repo, stdio: "pipe" });
}
