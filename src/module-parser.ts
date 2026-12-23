import { estimateMagikMappingConfidence } from "./confidence.js";
import type {
  MagikDependency,
  MagikParseResult,
  MagikPluginOptions,
  MagikSymbol,
} from "./types.js";

const SECTION_HEADERS = new Set([
  "requires",
  "optional",
  "description",
  "language",
  "hidden",
  "tests_modules",
  "modules",
  "end",
  "condition",
  "documentation",
  "data",
  "message",
  "source",
  "library",
  "images",
  "resources",
]);

const REQUIRE_SECTIONS = new Set(["requires", "optional", "modules", "tests_modules"]);

function stripComment(line: string): string {
  const hash = line.indexOf("#");
  return (hash === -1 ? line : line.slice(0, hash)).trim();
}

function moduleId(name: string): string {
  return `module:${name}`;
}

/**
 * Parse a Smallworld `module.def` or `product.def` file.
 *
 * The first non-comment line is `<name> <version>`. Subsequent section
 * headers (`requires`, `modules`, `description`, ...) delimit lists.
 */
export function parseModuleDef(
  filePath: string,
  content: string,
  options: MagikPluginOptions = {},
): MagikParseResult {
  const symbols: MagikSymbol[] = [];
  const dependencies: MagikDependency[] = [];
  const seen = new Set<string>();

  const lines = content.split(/\r?\n/);
  let moduleName: string | undefined;
  let section: string | undefined;
  let startLine = 1;
  let endLine = 1;
  let description: string | undefined;
  let attemptedRequires = 0;
  const seenRequires = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = lines[index] ?? "";
    const text = stripComment(raw);
    if (!text) {
      continue;
    }
    endLine = lineNumber;

    const lower = text.toLowerCase();
    if (SECTION_HEADERS.has(lower)) {
      section = lower;
      continue;
    }

    if (!moduleName) {
      const name = text.split(/\s+/)[0];
      if (!name) {
        continue;
      }
      moduleName = name;
      startLine = lineNumber;
      continue;
    }

    if (section === "description" && !description) {
      description = text;
    }

    if (!section || !REQUIRE_SECTIONS.has(section)) {
      continue;
    }

    const dependencyName = text.split(/\s+/)[0];
    if (!dependencyName || SECTION_HEADERS.has(dependencyName.toLowerCase())) {
      attemptedRequires += 1;
      continue;
    }

    const sourceId = moduleId(moduleName);
    const targetId = moduleId(dependencyName);
    const requireKey = dependencyName.toLowerCase();
    if (seenRequires.has(requireKey) || sourceId === targetId) {
      continue;
    }
    seenRequires.add(requireKey);
    attemptedRequires += 1;

    const key = `${sourceId}|requires_module|${targetId}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    dependencies.push({
      sourceId,
      targetId,
      kind: "requires_module",
      line: lineNumber,
    });
  }

  if (moduleName) {
    const symbol: MagikSymbol = {
      id: moduleId(moduleName),
      name: moduleName,
      packageName: "module",
      kind: "module",
      line: startLine,
      startLine,
      endLine,
      qualifiedName: moduleId(moduleName),
      signature: `${moduleName} module`,
      visibility: "public",
    };
    if (description) {
      symbol.docComment = description;
    }
    symbols.push(symbol);
  }

  const mapped = symbols.length + dependencies.length;
  const total = (moduleName ? 1 : 0) + attemptedRequires;

  return {
    filePath,
    packageName: "module",
    symbols,
    dependencies,
    confidence: estimateMagikMappingConfidence(
      {
        totalDefinitions: total,
        mappedDefinitions: mapped,
        dynamicDispatchCount: 0,
        unresolvedReceivers: 0,
        unclosedBlocks: moduleName ? 0 : 1,
        pragmaCoverage: 1,
        syntaxAnomalies: moduleName ? 0 : 1,
        callCount: 0,
        unmappedExecutable: moduleName ? 0 : 1,
      },
      options.confidenceThresholds,
    ),
  };
}
