/// <reference path="../plugin-api.d.ts" />
import type {
  GraphMetadata,
  IAnalysisFile,
  IAnalysisNode,
  IAnalysisRelation,
  IAnalysisSymbol,
  IFileAnalysisResult,
  IPlugin,
  IPluginAnalysisContext,
  IPluginEdgeType,
  IPluginFactory,
  IPluginFactoryOptions,
  IPluginNodeType,
} from "@codegraphy-dev/plugin-api";
import { analyzeDirectoryConfidence } from "./audit.js";
import {
  formatMappingConfidenceReport,
  summarizeMappingConfidence,
} from "./confidence.js";
import { emptyConfidence } from "./confidence.js";
import { parseLoadList } from "./load-list.js";
import { parseModuleDef } from "./module-parser.js";
import { parseMagikFile } from "./parser.js";
import type {
  MagikDependency,
  MagikParseResult,
  MagikPluginOptions,
  MagikSymbol,
} from "./types.js";
import {
  directoryName,
  joinPath,
  MagikWorkspaceIndex,
} from "./workspace-index.js";

export type {
  MagikConfidenceLevel,
  MagikConfidenceMetrics,
  MagikConfidenceThresholds,
  MagikDependency,
  MagikEdgeKind,
  MagikMappingConfidence,
  MagikParseResult,
  MagikPluginOptions,
  MagikPragma,
  MagikRecommendedStrategy,
  MagikSymbol,
  MagikSymbolKind,
  MagikVisibility,
  Token,
  TokenType,
} from "./types.js";
export { parseMagikFile } from "./parser.js";
export { parseModuleDef } from "./module-parser.js";
export { parseLoadList } from "./load-list.js";
export { tokenizeMagik } from "./tokenizer.js";
export {
  estimateMagikMappingConfidence,
  formatMappingConfidenceReport,
  summarizeMappingConfidence,
} from "./confidence.js";
export { analyzeDirectoryConfidence } from "./audit.js";
export type { MagikDirectoryConfidenceReport } from "./audit.js";

export const MAGIK_PLUGIN_ID = "codegraphy.magik";
export const MAGIK_PLUGIN_VERSION = "1.2.0";
export const MAGIK_API_VERSION = "^4.0.0";

const DEFAULT_EXTENSIONS = [".magik", ".def", ".txt"];
const MODULE_FILE_NAMES = new Set(["module.def", "product.def"]);
const DOC_COMMENT_LIMIT = 2000;

const NODE_TYPES: IPluginNodeType[] = [
  {
    id: "magik:exemplar",
    label: "Magik Exemplar",
    defaultVisible: true,
    matchSymbolKinds: ["exemplar"],
    matchSymbolLanguage: "magik",
    description: {
      description: "Slotted or indexed Magik exemplar defined with def_slotted_exemplar or def_indexed_exemplar.",
    },
  },
  {
    id: "magik:mixin",
    label: "Magik Mixin",
    defaultVisible: true,
    matchSymbolKinds: ["mixin"],
    matchSymbolLanguage: "magik",
    description: {
      description: "Magik mixin defined with def_mixin.",
    },
  },
  {
    id: "magik:method",
    label: "Magik Method",
    defaultVisible: true,
    matchSymbolKinds: ["method"],
    matchSymbolLanguage: "magik",
    description: {
      description: "Magik method defined with _method / _endmethod.",
    },
  },
  {
    id: "magik:module",
    label: "Smallworld Module",
    defaultVisible: true,
    matchSymbolKinds: ["module"],
    matchSymbolLanguage: "magik",
    description: {
      description: "Smallworld module or product declared in module.def or product.def.",
    },
  },
];

const EDGE_TYPES: IPluginEdgeType[] = [
  {
    id: "magik:defines_method",
    label: "Defines Method",
    defaultVisible: true,
    description: {
      description: "Connects an exemplar or mixin to a method it defines.",
    },
  },
  {
    id: "magik:requires_module",
    label: "Requires Module",
    defaultVisible: true,
    description: {
      description: "Connects a Smallworld module to modules listed in requires.",
    },
  },
  {
    id: "magik:loads_file",
    label: "Loads Magik File",
    defaultVisible: true,
    description: {
      description: "Connects a Smallworld module to a .magik file listed in load_list.txt.",
    },
  },
];

function fileName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  return (slash === -1 ? normalized : normalized.slice(slash + 1)).toLowerCase();
}

function extensionOf(filePath: string): string {
  const name = fileName(filePath);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot);
}

function isModuleDefinitionFile(filePath: string): boolean {
  return MODULE_FILE_NAMES.has(fileName(filePath));
}

function isLoadListFile(filePath: string): boolean {
  return fileName(filePath) === "load_list.txt";
}

function graphSymbolId(symbolId: string): string {
  return symbolId.startsWith("magik:") ? symbolId : `magik:${symbolId}`;
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

function toMetadata(
  symbol: MagikSymbol,
  result: MagikParseResult,
  moduleName?: string,
): GraphMetadata {
  const metadata: GraphMetadata = {
    language: "magik",
    source: MAGIK_PLUGIN_ID,
    pluginKind: symbol.kind,
    packageName: symbol.packageName,
    qualifiedName: symbol.qualifiedName ?? symbol.id,
    visibility: symbol.visibility ?? (symbol.isPrivate ? "private" : "public"),
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    confidenceScore: result.confidence.score,
    confidenceLevel: result.confidence.level,
    recommendedStrategy: result.confidence.recommendedStrategy,
  };
  if (symbol.containerId) {
    metadata.containerId = graphSymbolId(symbol.containerId);
  }
  if (symbol.docComment) {
    metadata.docComment = truncate(symbol.docComment, DOC_COMMENT_LIMIT);
  }
  if (symbol.isPrivate) {
    metadata.isPrivate = true;
  }
  if (symbol.isIter) {
    metadata.isIter = true;
  }
  if (symbol.isAbstract) {
    metadata.isAbstract = true;
  }
  if (symbol.pragma?.classifyLevel) {
    metadata.classifyLevel = symbol.pragma.classifyLevel;
  }
  if (symbol.pragma?.topics && symbol.pragma.topics.length > 0) {
    metadata.topics = symbol.pragma.topics.join(",");
  }
  if (symbol.pragma?.usage && symbol.pragma.usage.length > 0) {
    metadata.usage = symbol.pragma.usage.join(",");
  }
  if (moduleName) {
    metadata.moduleName = moduleName;
  }
  return metadata;
}

function mapRelationKind(kind: MagikDependency["kind"]): IAnalysisRelation["kind"] {
  switch (kind) {
    case "inherits":
      return "inherit";
    case "calls":
      return "call";
    case "defines_method":
      return "magik:defines_method";
    case "requires_module":
      return "magik:requires_module";
    case "loads_file":
      return "magik:loads_file";
  }
}

function mapParseResult(
  result: MagikParseResult,
  index: MagikWorkspaceIndex,
  workspaceRoot?: string,
): IFileAnalysisResult {
  const defined = new Set(result.symbols.map((symbol) => symbol.id));
  const moduleName =
    index.moduleForFile(result.filePath) ??
    (isModuleDefinitionFile(result.filePath) || isLoadListFile(result.filePath)
      ? directoryName(result.filePath)
      : undefined);

  const symbols: IAnalysisSymbol[] = result.symbols.map((symbol) => ({
    id: graphSymbolId(symbol.id),
    name: symbol.name,
    kind: symbol.kind,
    filePath: result.filePath,
    signature: symbol.signature,
    range: {
      startLine: symbol.startLine,
      endLine: symbol.endLine,
      ...(symbol.startColumn !== undefined ? { startColumn: symbol.startColumn } : {}),
      ...(symbol.endColumn !== undefined ? { endColumn: symbol.endColumn } : {}),
    },
    metadata: toMetadata(symbol, result, moduleName),
  }));

  const relations: IAnalysisRelation[] = result.dependencies.map((edge) => {
    const targetFile =
      edge.kind === "loads_file"
        ? workspaceRoot
          ? joinPath(directoryName(result.filePath) ? result.filePath.replace(/[/\\][^/\\]+$/, "") : result.filePath, edge.targetId)
          : edge.targetId
        : defined.has(edge.targetId)
          ? result.filePath
          : index.fileForSymbol(edge.targetId) ?? null;

    const relation: IAnalysisRelation = {
      kind: mapRelationKind(edge.kind),
      pluginId: MAGIK_PLUGIN_ID,
      sourceId: edge.kind,
      fromFilePath: result.filePath,
      fromSymbolId: graphSymbolId(edge.sourceId),
      specifier: edge.targetId,
      toFilePath: targetFile,
      metadata: {
        line: edge.line,
        ...(edge.variant ? { variant: edge.variant } : {}),
      },
    };

    if (edge.kind === "loads_file") {
      relation.toNodeId = typeof targetFile === "string" ? targetFile : edge.targetId;
      relation.resolvedPath = typeof targetFile === "string" ? targetFile : null;
    } else {
      relation.toSymbolId = graphSymbolId(edge.targetId);
    }
    if (edge.variant) {
      relation.variant = edge.variant;
    }
    return relation;
  });

  const fileNode: IAnalysisNode = {
    id: result.filePath,
    nodeType: "file",
    label: fileName(result.filePath),
    filePath: result.filePath,
    metadata: {
      language: "magik",
      source: MAGIK_PLUGIN_ID,
      packageName: result.packageName,
      confidenceScore: result.confidence.score,
      confidenceRatio: result.confidence.ratio,
      confidenceLevel: result.confidence.level,
      recommendedStrategy: result.confidence.recommendedStrategy,
      confidenceReasons: result.confidence.reasons.join(" | "),
      dynamicDispatchCount: result.confidence.metrics.dynamicDispatchCount,
      unresolvedReceivers: result.confidence.metrics.unresolvedReceivers,
      unclosedBlocks: result.confidence.metrics.unclosedBlocks,
      syntaxAnomalies: result.confidence.metrics.syntaxAnomalies,
      pragmaCoverage: result.confidence.metrics.pragmaCoverage,
      ...(moduleName ? { moduleName } : {}),
    },
  };

  return {
    filePath: result.filePath,
    nodes: [fileNode],
    symbols,
    relations,
  };
}

function readMagikOptions(
  init?: MagikPluginOptions | IPluginFactoryOptions,
): MagikPluginOptions {
  if (!init) {
    return {};
  }

  const factory = init as IPluginFactoryOptions;
  const direct = init as MagikPluginOptions;
  const nested =
    factory.options && typeof factory.options === "object"
      ? (factory.options as MagikPluginOptions)
      : {};

  return {
    defaultPackage: nested.defaultPackage ?? direct.defaultPackage,
    includeModuleDef: nested.includeModuleDef ?? direct.includeModuleDef,
    includeLoadList: nested.includeLoadList ?? direct.includeLoadList,
    extensions: nested.extensions ?? direct.extensions,
    confidenceThresholds: nested.confidenceThresholds ?? direct.confidenceThresholds,
  };
}

function resolveExtensions(options: MagikPluginOptions): string[] {
  const extensions = options.extensions ?? DEFAULT_EXTENSIONS;
  return extensions.map((extension) =>
    extension.startsWith(".") ? extension.toLowerCase() : `.${extension.toLowerCase()}`,
  );
}

export function analyzeMagikPath(
  filePath: string,
  content: string,
  options: MagikPluginOptions = {},
): MagikParseResult {
  if (isModuleDefinitionFile(filePath)) {
    if (options.includeModuleDef === false) {
      return {
        filePath,
        packageName: "module",
        symbols: [],
        dependencies: [],
        confidence: emptyConfidence(options.confidenceThresholds),
      };
    }
    return parseModuleDef(filePath, content, options);
  }
  if (isLoadListFile(filePath)) {
    if (options.includeLoadList === false) {
      return {
        filePath,
        packageName: "module",
        symbols: [],
        dependencies: [],
        confidence: emptyConfidence(options.confidenceThresholds),
      };
    }
    return parseLoadList(filePath, content, options);
  }
  return parseMagikFile(filePath, content, options);
}

function indexDefinitions(index: MagikWorkspaceIndex, result: MagikParseResult): void {
  for (const symbol of result.symbols) {
    index.rememberSymbol(symbol.id, result.filePath);
  }
}

function indexLoadList(
  index: MagikWorkspaceIndex,
  filePath: string,
  content: string,
  workspaceRoot: string,
): void {
  const moduleName = directoryName(filePath);
  const moduleDir = filePath.replace(/[/\\][^/\\]+$/, "");
  for (const rawLine of content.split(/\r?\n/)) {
    const hash = rawLine.indexOf("#");
    const text = (hash === -1 ? rawLine : rawLine.slice(0, hash)).trim();
    if (!text) {
      continue;
    }
    index.rememberFileModule(joinPath(moduleDir, text), moduleName);
    index.rememberFileModule(joinPath(workspaceRoot, text), moduleName);
  }
}

/**
 * Create the CodeGraphy Core plugin for GE Smallworld Magik.
 *
 * Accepts either Magik plugin options or the official `IPluginFactoryOptions`
 * object supplied by CodeGraphy (`{ dataHost, options }`).
 */
export function createMagikPlugin(
  init?: MagikPluginOptions | IPluginFactoryOptions,
): IPlugin {
  const options = readMagikOptions(init);
  const supportedExtensions = resolveExtensions(options);
  const index = new MagikWorkspaceIndex();
  const confidenceByFile = new Map<string, MagikParseResult>();

  const plugin: IPlugin = {
    id: MAGIK_PLUGIN_ID,
    name: "GE Smallworld Magik",
    version: MAGIK_PLUGIN_VERSION,
    apiVersion: MAGIK_API_VERSION,
    supportedExtensions,
    defaultFilters: ["**/images/**", "**/*.msf", "**/*.mf"],
    updateImpact: {
      toggle: "reanalyze-plugin-files",
      defaultSetting: "reanalyze-plugin-files",
      settings: {
        defaultPackage: "reanalyze-plugin-files",
        includeModuleDef: "reanalyze-plugin-files",
        includeLoadList: "reanalyze-plugin-files",
        extensions: "requires-full-index",
        confidenceThresholds: "projection-only",
      },
    },
    sources: [
      {
        id: "inherits",
        name: "Inheritance",
        description: "Exemplar or mixin parent list",
      },
      {
        id: "defines_method",
        name: "Method definition",
        description: "Exemplar or mixin defines a Magik method",
      },
      {
        id: "calls",
        name: "Method calls",
        description: "_self, _super, qualified, and literal perform() calls",
      },
      {
        id: "requires_module",
        name: "Module requires",
        description: "module.def and product.def dependency sections",
      },
      {
        id: "loads_file",
        name: "Load list",
        description: "Magik files listed in module load_list.txt",
      },
    ],
    contributeNodeTypes() {
      return NODE_TYPES;
    },
    contributeEdgeTypes() {
      return EDGE_TYPES;
    },
    contributeGraphScopeCapabilities() {
      return {
        nodeTypes: [
          "file",
          "symbol",
          "variable",
          "magik:exemplar",
          "magik:mixin",
          "magik:method",
          "magik:module",
        ],
        edgeTypes: [
          "inherit",
          "call",
          "contains",
          "load",
          "magik:defines_method",
          "magik:requires_module",
          "magik:loads_file",
        ],
      };
    },
    async initialize(): Promise<void> {
      index.clear();
      confidenceByFile.clear();
    },
    async onPreAnalyze(
      files: IAnalysisFile[],
      workspaceRoot: string,
    ): Promise<void> {
      index.clear();
      confidenceByFile.clear();
      for (const file of files) {
        const path = file.absolutePath;
        if (isLoadListFile(path) && options.includeLoadList !== false) {
          indexLoadList(index, path, file.content, workspaceRoot);
          continue;
        }
        if (
          path.toLowerCase().endsWith(".magik") ||
          isModuleDefinitionFile(path)
        ) {
          indexDefinitions(index, analyzeMagikPath(path, file.content, options));
        }
      }
    },
    async onFilesChanged(
      files: IAnalysisFile[],
      workspaceRoot: string,
    ): Promise<readonly string[] | void> {
      const reanalyze: string[] = [];
      for (const file of files) {
        if (isLoadListFile(file.absolutePath) && options.includeLoadList !== false) {
          indexLoadList(index, file.absolutePath, file.content, workspaceRoot);
          reanalyze.push(file.relativePath);
          continue;
        }
        if (
          file.absolutePath.toLowerCase().endsWith(".magik") ||
          isModuleDefinitionFile(file.absolutePath)
        ) {
          indexDefinitions(index, analyzeMagikPath(file.absolutePath, file.content, options));
        }
      }
      return reanalyze;
    },
    async analyzeFile(
      filePath: string,
      content: string,
      workspaceRoot: string,
      _context?: IPluginAnalysisContext,
    ): Promise<IFileAnalysisResult> {
      const extension = extensionOf(filePath);
      if (!supportedExtensions.includes(extension) && !supportedExtensions.includes("*")) {
        return { filePath, symbols: [], relations: [] };
      }
      if (extension === ".def" && !isModuleDefinitionFile(filePath)) {
        return { filePath, symbols: [], relations: [] };
      }
      if (extension === ".txt" && !isLoadListFile(filePath)) {
        return { filePath, symbols: [], relations: [] };
      }
      const parsed = analyzeMagikPath(filePath, content, options);
      indexDefinitions(index, parsed);
      confidenceByFile.set(filePath, parsed);
      return mapParseResult(parsed, index, workspaceRoot);
    },
    onPostAnalyze(): void {
      const results = [...confidenceByFile.values()];
      if (results.length === 0) {
        return;
      }
      summarizeMappingConfidence(results, options.confidenceThresholds);
    },
    onUnload(): void {
      index.clear();
      confidenceByFile.clear();
    },
  };

  return plugin;
}

const factory: IPluginFactory = (factoryOptions?: IPluginFactoryOptions) =>
  createMagikPlugin(factoryOptions);

export default factory;
