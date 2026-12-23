import { emptyConfidence, estimateMagikMappingConfidence } from "./confidence.js";
import type {
  MagikDependency,
  MagikParseResult,
  MagikPluginOptions,
  MagikSymbol,
} from "./types.js";

function stripComment(line: string): string {
  const hash = line.indexOf("#");
  return (hash === -1 ? line : line.slice(0, hash)).trim();
}

function directoryName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return parts[parts.length - 2] ?? "module";
  }
  return "module";
}

/**
 * Parse a Smallworld `load_list.txt` file.
 *
 * Each non-comment line is a Magik source file loaded by the surrounding module.
 */
export function parseLoadList(
  filePath: string,
  content: string,
  options: MagikPluginOptions = {},
): MagikParseResult {
  const moduleName = directoryName(filePath);
  const moduleId = `module:${moduleName}`;
  const lines = content.split(/\r?\n/);
  const symbols: MagikSymbol[] = [];
  const dependencies: MagikDependency[] = [];
  const seen = new Set<string>();
  let firstLine = 1;
  let lastLine = 1;

  const listSymbol: MagikSymbol = {
    id: `load_list:${moduleName}`,
    name: `${moduleName}/load_list.txt`,
    packageName: "module",
    kind: "load_list",
    line: 1,
    startLine: 1,
    endLine: Math.max(lines.length, 1),
    qualifiedName: `module:${moduleName}/load_list`,
    containerId: moduleId,
    signature: `load_list ${moduleName}`,
  };
  symbols.push(listSymbol);

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const text = stripComment(lines[index] ?? "");
    if (!text) {
      continue;
    }
    if (firstLine === 1) {
      firstLine = lineNumber;
    }
    lastLine = lineNumber;
    const target = text.replace(/\\/g, "/");
    const key = `${moduleId}|loads_file|${target}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    dependencies.push({
      sourceId: moduleId,
      targetId: target,
      kind: "loads_file",
      line: lineNumber,
    });
  }

  listSymbol.startLine = firstLine;
  listSymbol.line = firstLine;
  listSymbol.endLine = lastLine;

  return {
    filePath,
    packageName: "module",
    symbols,
    dependencies,
    confidence:
      dependencies.length === 0
        ? emptyConfidence(options.confidenceThresholds)
        : estimateMagikMappingConfidence(
            {
              totalDefinitions: 1,
              mappedDefinitions: 1,
              dynamicDispatchCount: 0,
              unresolvedReceivers: 0,
              unclosedBlocks: 0,
              pragmaCoverage: 1,
              syntaxAnomalies: 0,
              callCount: 0,
              unmappedExecutable: 0,
            },
            options.confidenceThresholds,
          ),
  };
}
