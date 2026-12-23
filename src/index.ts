/// <reference path="../plugin-api.d.ts" />
import type {
  GraphMetadata,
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
import { parseModuleDef } from "./module-parser.js";
import { parseMagikFile } from "./parser.js";
import type {
  MagikDependency,
  MagikParseResult,
  MagikPluginOptions,
  MagikSymbol,
} from "./types.js";

export type {
  MagikDependency,
  MagikEdgeKind,
  MagikParseResult,
  MagikPluginOptions,
  MagikPragma,
  MagikSymbol,
  MagikSymbolKind,
  Token,
  TokenType,
} from "./types.js";
export { parseMagikFile } from "./parser.js";
export { parseModuleDef } from "./module-parser.js";
export { tokenizeMagik } from "./tokenizer.js";

export const MAGIK_PLUGIN_ID = "codegraphy.magik";
export const MAGIK_PLUGIN_VERSION = "1.0.0";
export const MAGIK_API_VERSION = "^4.0.0";

const DEFAULT_EXTENSIONS = [".magik", ".def"];
const MODULE_FILE_NAMES = new Set(["module.def", "product.def"]);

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

function graphSymbolId(symbolId: string): string {
  return symbolId.startsWith("magik:") ? symbolId : `magik:${symbolId}`;
}

function toMetadata(symbol: MagikSymbol): GraphMetadata {
  const metadata: GraphMetadata = {
    language: "magik",
    source: MAGIK_PLUGIN_ID,
    pluginKind: symbol.kind,
    packageName: symbol.packageName,
  };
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
  }
}

function mapParseResult(result: MagikParseResult): IFileAnalysisResult {
  const defined = new Set(result.symbols.map((symbol) => symbol.id));
  const symbols: IAnalysisSymbol[] = result.symbols.map((symbol) => ({
    id: graphSymbolId(symbol.id),
    name: symbol.name,
    kind: symbol.kind,
    filePath: result.filePath,
    range: {
      startLine: symbol.line,
      endLine: symbol.line,
    },
    metadata: toMetadata(symbol),
  }));

  const relations: IAnalysisRelation[] = result.dependencies.map((edge) => {
    const relation: IAnalysisRelation = {
      kind: mapRelationKind(edge.kind),
      sourceId: edge.kind,
      fromFilePath: result.filePath,
      fromSymbolId: graphSymbolId(edge.sourceId),
      toSymbolId: graphSymbolId(edge.targetId),
      specifier: edge.targetId,
      toFilePath: defined.has(edge.targetId) ? result.filePath : null,
    };
    return relation;
  });

  return {
    filePath: result.filePath,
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
    extensions: nested.extensions ?? direct.extensions,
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
      };
    }
    return parseModuleDef(filePath, content);
  }
  return parseMagikFile(filePath, content, options);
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
        extensions: "requires-full-index",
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
        description: "_self, _super, and qualified Magik method calls",
      },
      {
        id: "requires_module",
        name: "Module requires",
        description: "module.def and product.def dependency sections",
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
          "magik:defines_method",
          "magik:requires_module",
        ],
      };
    },
    async analyzeFile(
      filePath: string,
      content: string,
      _workspaceRoot: string,
      _context?: IPluginAnalysisContext,
    ): Promise<IFileAnalysisResult> {
      const extension = extensionOf(filePath);
      if (!supportedExtensions.includes(extension) && !supportedExtensions.includes("*")) {
        return { filePath, symbols: [], relations: [] };
      }
      if (extension === ".def" && !isModuleDefinitionFile(filePath)) {
        return { filePath, symbols: [], relations: [] };
      }
      return mapParseResult(analyzeMagikPath(filePath, content, options));
    },
  };

  return plugin;
}

const factory: IPluginFactory = (factoryOptions?: IPluginFactoryOptions) =>
  createMagikPlugin(factoryOptions);

export default factory;
