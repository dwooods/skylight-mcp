import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOOL_EFFECTS } from "../src/tools/registry.js";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

/** Rows of the form | `tool_a` / `tool_b` | effect | ... | in the Available Tools section. */
function documentedEffects(): Map<string, string> {
  const section = readme.slice(readme.indexOf("## Available Tools"), readme.indexOf("## Example Queries"));
  const found = new Map<string, string>();
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 4 || !cells[1]!.startsWith("`")) continue;
    const names = [...cells[1]!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!);
    for (const name of names) found.set(name, cells[2]!);
  }
  return found;
}

describe("README support matrix", () => {
  const documented = documentedEffects();

  it("documents every registered tool", () => {
    const missing = Object.keys(TOOL_EFFECTS).filter((t) => !documented.has(t));
    expect(missing, "add these tools to the README Available Tools tables").toEqual([]);
  });

  it("documents no tool that does not exist", () => {
    const extra = [...documented.keys()].filter((t) => !(t in TOOL_EFFECTS));
    expect(extra, "remove these from the README").toEqual([]);
  });

  it("states the same effect the registry enforces", () => {
    const wrong = Object.entries(TOOL_EFFECTS)
      .filter(([name, effect]) => documented.get(name) !== effect)
      .map(([name, effect]) => `${name}: registry says ${effect}, README says ${documented.get(name)}`);
    expect(wrong).toEqual([]);
  });
});

describe("README Skylight API calls", () => {
  it("names every part of every path the endpoint modules call", () => {
    const table = readme.slice(readme.indexOf("## Skylight API calls used"), readme.indexOf("## Example Queries"));
    const named = new Set(table.match(/[a-z_]+/g));
    const dir = new URL("../src/api/endpoints/", import.meta.url);
    const parts = new Set<string>();
    for (const file of readdirSync(dir)) {
      const code = readFileSync(new URL(file, dir), "utf8").replace(/^import .*$/gm, "");
      // Path literals: "/api/..." or a template that adds to one, such as `${ALBUMS}/add_to`.
      for (const [, path] of code.matchAll(/["`]((?:\/api\/|\$\{\w+(?:\([^)]*\))?\}\/)[^"`\s]*)/g)) {
        for (const part of path!.replace(/\$?\{[^}]*\}/g, "").split("/")) if (/^[a-z_]+$/.test(part) && part !== "api") parts.add(part);
      }
    }
    expect(parts.size).toBeGreaterThan(30);
    expect([...parts].filter((p) => !named.has(p)), "add these calls to the README's Skylight API calls table").toEqual([]);
  });
});
