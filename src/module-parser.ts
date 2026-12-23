import type { MagikDependency, MagikParseResult, MagikSymbol } from "./types.js";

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
export function parseModuleDef(filePath: string, content: string): MagikParseResult {
  const symbols: MagikSymbol[] = [];
  const dependencies: MagikDependency[] = [];
  const seen = new Set<string>();

  const lines = content.split(/\r?\n/);
  let moduleName: string | undefined;
  let section: string | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const text = stripComment(lines[index] ?? "");
    if (!text) {
      continue;
    }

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
      const symbol: MagikSymbol = {
        id: moduleId(moduleName),
        name: moduleName,
        packageName: "module",
        kind: "module",
        line: lineNumber,
      };
      symbols.push(symbol);
      continue;
    }

    if (!section || !REQUIRE_SECTIONS.has(section)) {
      continue;
    }

    const dependencyName = text.split(/\s+/)[0];
    if (!dependencyName || SECTION_HEADERS.has(dependencyName.toLowerCase())) {
      continue;
    }

    const sourceId = moduleId(moduleName);
    const targetId = moduleId(dependencyName);
    const key = `${sourceId}|requires_module|${targetId}`;
    if (seen.has(key) || sourceId === targetId) {
      continue;
    }
    seen.add(key);
    const edge: MagikDependency = {
      sourceId,
      targetId,
      kind: "requires_module",
      line: lineNumber,
    };
    dependencies.push(edge);
  }

  return {
    filePath,
    packageName: "module",
    symbols,
    dependencies,
  };
}
