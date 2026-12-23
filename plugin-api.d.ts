/**
 * Declaration shim for `@codegraphy-dev/plugin-api@8.0.0`.
 *
 * The published package is type-only and points `exports["."].types` at
 * `./src/index.ts`. Those sources use extensionless relative imports, which
 * TypeScript rejects under `moduleResolution: NodeNext`. This file restates
 * the public 8.0.0 contracts used by the Magik plugin so `tsc` can typecheck
 * without changing the official import specifier.
 */
declare module "@codegraphy-dev/plugin-api" {
  export type CoreNodeType = "file" | "folder" | "package" | "symbol" | "variable";
  export type NodeType = CoreNodeType | (string & {});

  export type CoreEdgeKind =
    | "nests"
    | "include"
    | "import"
    | "using"
    | "type-import"
    | "type"
    | "call"
    | "inherit"
    | "implements"
    | "event"
    | "reexport"
    | "reference"
    | "load"
    | "contains"
    | "overrides";

  export type GraphEdgeKind = CoreEdgeKind | `${string}:${string}`;
  export type GraphMetadataValue = string | number | boolean | null;
  export type GraphMetadata = Record<string, GraphMetadataValue>;

  export interface IAnalysisRange {
    startLine: number;
    startColumn?: number;
    endLine: number;
    endColumn?: number;
  }

  export interface IPluginGraphTypeExample {
    label?: string;
    code: string;
  }

  export interface IPluginGraphTypeDescription {
    description: string;
    examples?: IPluginGraphTypeExample[];
  }

  export interface IPluginNodeType {
    id: NodeType;
    label: string;
    defaultVisible: boolean;
    description?: IPluginGraphTypeDescription;
    parentId?: NodeType;
    matchSymbolKinds?: string[];
    matchSymbolPluginKind?: string;
    matchSymbolSource?: string;
    matchSymbolLanguage?: string;
    matchSymbolFilePath?: string;
  }

  export interface IPluginEdgeType {
    id: GraphEdgeKind;
    label: string;
    defaultVisible: boolean;
    description?: IPluginGraphTypeDescription;
  }

  export interface IAnalysisNode {
    id: string;
    nodeType: NodeType;
    label: string;
    filePath?: string;
    parentId?: string;
    metadata?: GraphMetadata;
  }

  export interface IAnalysisSymbol {
    id: string;
    name: string;
    kind: string;
    filePath: string;
    signature?: string;
    range?: IAnalysisRange;
    metadata?: GraphMetadata;
  }

  export interface IAnalysisRelation {
    kind: GraphEdgeKind;
    pluginId?: string;
    sourceId: string;
    fromFilePath: string;
    toFilePath?: string | null;
    fromNodeId?: string;
    toNodeId?: string;
    fromSymbolId?: string;
    toSymbolId?: string;
    specifier?: string;
    type?: string;
    variant?: string;
    resolvedPath?: string | null;
    metadata?: GraphMetadata;
  }

  export interface IFileAnalysisResult {
    filePath: string;
    nodeTypes?: IPluginNodeType[];
    edgeTypes?: IPluginEdgeType[];
    nodes?: IAnalysisNode[];
    symbols?: IAnalysisSymbol[];
    relations?: IAnalysisRelation[];
  }

  export interface IConnectionSource {
    id: string;
    name: string;
    description: string;
  }

  export interface IPluginDataSaveOptions {
    undoLabel?: string;
  }

  export interface IPluginDataHost {
    loadData<T>(fallback: T): T;
    saveData<T>(data: T, options?: IPluginDataSaveOptions): Promise<void>;
  }

  export interface IAnalysisFile {
    absolutePath: string;
    relativePath: string;
    content: string;
  }

  export interface IPluginAnalysisFileSystem {
    exists(filePath: string): Promise<boolean>;
    isDirectory(filePath: string): Promise<boolean>;
    isFile(filePath: string): Promise<boolean>;
    listDirectory(filePath: string): Promise<string[] | null>;
    readTextFile(filePath: string): Promise<string | null>;
  }

  export interface IPluginWorkspaceFile {
    absolutePath: string;
    relativePath: string;
    extension: string;
  }

  export interface IPluginAnalysisContext {
    fileSystem: IPluginAnalysisFileSystem;
    workspaceFiles?: readonly IPluginWorkspaceFile[];
    features?: {
      symbols?: boolean;
    };
    options?: Record<string, unknown>;
  }

  export interface IPluginFactoryOptions {
    dataHost?: IPluginDataHost;
    options?: Record<string, unknown>;
  }

  export type IPluginFactory = (
    options?: IPluginFactoryOptions,
  ) => IPlugin | Promise<IPlugin>;

  export type IPluginUpdateImpact =
    | "settings-only"
    | "projection-only"
    | "reanalyze-plugin-files"
    | "requires-full-index";

  export interface IPluginUpdateImpactPolicy {
    toggle: IPluginUpdateImpact;
    defaultSetting?: IPluginUpdateImpact;
    settings?: Record<string, IPluginUpdateImpact>;
  }

  export interface IGraphData {
    nodes: unknown[];
    edges: unknown[];
  }

  export interface IPlugin {
    id: string;
    name: string;
    version: string;
    apiVersion: string;
    supportedExtensions: string[];
    sources?: IConnectionSource[];
    defaultFilters?: string[];
    updateImpact?: IPluginUpdateImpactPolicy;
    analyzeFile?(
      filePath: string,
      content: string,
      workspaceRoot: string,
      context?: IPluginAnalysisContext,
    ): Promise<IFileAnalysisResult>;
    contributeNodeTypes?(): IPluginNodeType[];
    contributeEdgeTypes?(): IPluginEdgeType[];
    contributeGraphScopeCapabilities?(context?: {
      filePaths: readonly string[];
    }): {
      nodeTypes?: readonly NodeType[];
      edgeTypes?: readonly GraphEdgeKind[];
    };
    initialize?(
      workspaceRoot: string,
      context?: IPluginAnalysisContext,
    ): Promise<void>;
    onWorkspaceReady?(graph: IGraphData): void;
    onPreAnalyze?(
      files: IAnalysisFile[],
      workspaceRoot: string,
      context?: IPluginAnalysisContext,
    ): Promise<void>;
    onFilesChanged?(
      files: IAnalysisFile[],
      workspaceRoot: string,
      context?: IPluginAnalysisContext,
    ): Promise<readonly string[] | void>;
    onPostAnalyze?(graph: IGraphData): void;
    onGraphRebuild?(graph: IGraphData): void;
    onUnload?(): void;
  }
}
