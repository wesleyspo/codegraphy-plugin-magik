/**
 * Domain types for Magik / GE Smallworld analysis.
 * These models are independent of the CodeGraphy plugin API.
 */

export type MagikSymbolKind =
  | "module"
  | "exemplar"
  | "mixin"
  | "method"
  | "shared_constant"
  | "shared_variable"
  | "property"
  | "slot_access"
  | "pseudo_slot"
  | "global"
  | "load_list";

export type MagikEdgeKind =
  | "inherits"
  | "defines_method"
  | "calls"
  | "requires_module"
  | "loads_file";

export type MagikVisibility = "public" | "private";

export interface MagikPragma {
  classifyLevel?: string;
  topics?: string[];
  usage?: string[];
}

export interface MagikSymbol {
  id: string;
  name: string;
  packageName: string;
  kind: MagikSymbolKind;
  /** Start line. Kept as `line` for compatibility with the first plugin release. */
  line: number;
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
  signature?: string;
  docComment?: string;
  visibility?: MagikVisibility;
  qualifiedName?: string;
  containerId?: string;
  isPrivate?: boolean;
  isIter?: boolean;
  isAbstract?: boolean;
  pragma?: MagikPragma;
}

export interface MagikDependency {
  sourceId: string;
  targetId: string;
  kind: MagikEdgeKind;
  line: number;
  variant?: string;
}

export type MagikConfidenceLevel = "high" | "medium" | "low";

export type MagikRecommendedStrategy =
  | "use-graph"
  | "verify-flagged-in-source"
  | "read-source-directly";

export interface MagikConfidenceThresholds {
  high?: number;
  medium?: number;
}

export interface MagikConfidenceMetrics {
  totalDefinitions: number;
  mappedDefinitions: number;
  dynamicDispatchCount: number;
  unresolvedReceivers: number;
  unclosedBlocks: number;
  pragmaCoverage: number;
  syntaxAnomalies: number;
  callCount: number;
  unmappedExecutable: number;
}

export interface MagikMappingConfidence {
  score: number;
  ratio: number;
  level: MagikConfidenceLevel;
  recommendedStrategy: MagikRecommendedStrategy;
  metrics: MagikConfidenceMetrics;
  reasons: string[];
}

export interface MagikParseResult {
  filePath: string;
  packageName: string;
  symbols: MagikSymbol[];
  dependencies: MagikDependency[];
  confidence: MagikMappingConfidence;
}

export interface MagikPluginOptions {
  defaultPackage?: string;
  includeModuleDef?: boolean;
  includeLoadList?: boolean;
  extensions?: string[];
  confidenceThresholds?: MagikConfidenceThresholds;
}

export type TokenType =
  | "keyword"
  | "symbol"
  | "identifier"
  | "literal"
  | "doccomment"
  | "dot"
  | "colon"
  | "lparen"
  | "rparen"
  | "lbrace"
  | "rbrace"
  | "lbracket"
  | "rbracket"
  | "comma"
  | "assign"
  | "other";

export interface Token {
  type: TokenType;
  value: string;
  lower: string;
  line: number;
  column: number;
}
