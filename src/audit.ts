import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseLoadList } from "./load-list.js";
import { parseModuleDef } from "./module-parser.js";
import { parseMagikFile } from "./parser.js";
import {
  formatMappingConfidenceReport,
  summarizeMappingConfidence,
} from "./confidence.js";
import type {
  MagikMappingConfidence,
  MagikParseResult,
  MagikPluginOptions,
} from "./types.js";

const SKIP_DIRECTORIES = new Set([
  ".git",
  "node_modules",
  "dist",
  "images",
]);

export interface MagikDirectoryConfidenceReport {
  root: string;
  results: MagikParseResult[];
  summary: MagikMappingConfidence;
  text: string;
}

function fileName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return (slash === -1 ? normalized : normalized.slice(slash + 1)).toLowerCase();
}

function shouldParse(filePath: string, options: MagikPluginOptions): boolean {
  const name = fileName(filePath);
  if (name.endsWith(".magik")) {
    return true;
  }
  if ((options.includeModuleDef ?? true) && (name === "module.def" || name === "product.def")) {
    return true;
  }
  if ((options.includeLoadList ?? true) && name === "load_list.txt") {
    return true;
  }
  return false;
}

async function walk(directory: string, files: string[]): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRECTORIES.has(entry.name)) {
        await walk(fullPath, files);
      }
      continue;
    }
    if (entry.isFile()) {
      files.push(fullPath);
    }
  }
}

export async function analyzeDirectoryConfidence(
  root: string,
  options: MagikPluginOptions = {},
): Promise<MagikDirectoryConfidenceReport> {
  const rootStat = await stat(root);
  if (!rootStat.isDirectory()) {
    throw new Error(`Not a directory: ${root}`);
  }

  const files: string[] = [];
  await walk(root, files);
  const results: MagikParseResult[] = [];

  for (const filePath of files) {
    if (!shouldParse(filePath, options)) {
      continue;
    }
    const content = await readFile(filePath, "utf8");
    const name = fileName(filePath);
    if (name === "module.def" || name === "product.def") {
      results.push(parseModuleDef(filePath, content, options));
    } else if (name === "load_list.txt") {
      results.push(parseLoadList(filePath, content, options));
    } else {
      results.push(parseMagikFile(filePath, content, options));
    }
  }

  const summary = summarizeMappingConfidence(results, options.confidenceThresholds);
  return {
    root,
    results,
    summary,
    text: formatMappingConfidenceReport(results, summary),
  };
}
