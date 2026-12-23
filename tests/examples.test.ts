import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  analyzeDirectoryConfidence,
  parseMagikFile,
  parseModuleDef,
} from "../src/index.js";

const examplesRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");

async function readExample(relativePath: string): Promise<string> {
  return readFile(join(examplesRoot, relativePath), "utf8");
}

describe("clean model scripts", () => {
  it("maps the synthetic enterprise module without unmatched-block penalties", async () => {
    const exemplar = parseMagikFile(
      "network_asset.magik",
      await readExample("clean/modules/network_assets/source/network_asset.magik"),
    );
    expect(exemplar.symbols.some((symbol) => symbol.kind === "pseudo_slot")).toBe(true);
    expect(exemplar.symbols.some((symbol) => symbol.id === "user:network_asset.crew_label")).toBe(true);
    expect(exemplar.symbols.some((symbol) => symbol.id === "user:network_asset.default_status")).toBe(true);
    expect(exemplar.symbols.some((symbol) => symbol.id === "user:network_asset.asset_key")).toBe(true);
    expect(exemplar.confidence.metrics.syntaxAnomalies).toBe(0);
    expect(exemplar.symbols.find((symbol) => symbol.kind === "exemplar")?.endLine).toBeGreaterThan(
      exemplar.symbols.find((symbol) => symbol.kind === "exemplar")?.startLine ?? 0,
    );
    expect(exemplar.confidence.metrics.unclosedBlocks).toBe(0);
    expect(exemplar.confidence.level).toBe("high");

    const methods = parseMagikFile(
      "network_asset_methods.magik",
      await readExample("clean/modules/network_assets/source/network_asset_methods.magik"),
    );
    expect(methods.confidence.metrics.unclosedBlocks).toBe(0);
    expect(methods.symbols.some((symbol) => symbol.name === "network_asset.load_related")).toBe(true);
    expect(methods.dependencies.some((edge) => edge.variant === "dynamic")).toBe(true);
    expect(methods.dependencies.some((edge) => edge.variant === "dynamic-unresolved")).toBe(true);
    expect(methods.dependencies.some((edge) => edge.variant === "assignment")).toBe(true);
    expect(methods.confidence.level).toBe("high");
    expect(methods.confidence.recommendedStrategy).toBe("use-graph");

    const procedures = parseMagikFile(
      "asset_procedures.magik",
      await readExample("clean/modules/network_assets/source/asset_procedures.magik"),
    );
    const globalProc = procedures.symbols.find((symbol) => symbol.id === "user:normalise_asset_id");
    expect(globalProc?.endLine).toBeGreaterThan(globalProc?.startLine ?? 0);
    expect(procedures.confidence.metrics.unclosedBlocks).toBe(0);

    const moduleDef = parseModuleDef(
      "module.def",
      await readExample("clean/modules/network_assets/module.def"),
    );
    expect(moduleDef.dependencies.map((edge) => edge.targetId)).toEqual([
      "module:sw_core",
      "module:sw_geometry",
      "module:asset_common",
    ]);
    expect(moduleDef.confidence.score).toBe(100);
  });

  it("audits the clean workspace as high confidence", async () => {
    const report = await analyzeDirectoryConfidence(join(examplesRoot, "clean"));
    expect(report.results.length).toBeGreaterThanOrEqual(6);
    expect(report.summary.metrics.unclosedBlocks).toBe(0);
    expect(report.summary.level).toBe("high");
    expect(report.summary.recommendedStrategy).toBe("use-graph");
  });
});

describe("syntax-error model scripts", () => {
  it("never crashes and flags every malformed fixture", async () => {
    const directory = join(examplesRoot, "syntax-errors");
    const files = (await readdir(directory)).filter((name) => name.endsWith(".magik"));
    expect(files.length).toBeGreaterThanOrEqual(6);

    for (const file of files) {
      const source = await readFile(join(directory, file), "utf8");
      expect(() => parseMagikFile(file, source)).not.toThrow();
      const result = parseMagikFile(file, source);
      expect(result.confidence.level).not.toBe("high");
      expect(result.confidence.recommendedStrategy).not.toBe("use-graph");
      expect(
        result.confidence.metrics.unclosedBlocks + result.confidence.metrics.syntaxAnomalies,
      ).toBeGreaterThan(0);
    }
  });

  it("still extracts valid symbols around syntax errors", async () => {
    const missing = parseMagikFile(
      "missing_endmethod.magik",
      await readExample("syntax-errors/missing_endmethod.magik"),
    );
    expect(missing.symbols.some((symbol) => symbol.name === "survey_crew.ok")).toBe(true);
    expect(missing.symbols.some((symbol) => symbol.name === "survey_crew.reset")).toBe(true);

    const brokenSlot = parseMagikFile(
      "broken_slot_access.magik",
      await readExample("syntax-errors/broken_slot_access.magik"),
    );
    expect(brokenSlot.symbols.some((symbol) => symbol.name === "broken_asset.ok")).toBe(true);

    const report = await analyzeDirectoryConfidence(join(examplesRoot, "syntax-errors"));
    expect(report.summary.level).not.toBe("high");
    expect(report.summary.recommendedStrategy).not.toBe("use-graph");
    expect(report.summary.metrics.unclosedBlocks + report.summary.metrics.syntaxAnomalies).toBeGreaterThan(
      0,
    );
  });
});
