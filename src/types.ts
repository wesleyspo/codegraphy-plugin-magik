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
  | "global";

export type MagikEdgeKind =
  | "inherits"
  | "defines_method"
  | "calls"
  | "requires_module";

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
  line: number;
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
}

export interface MagikParseResult {
  filePath: string;
  packageName: string;
  symbols: MagikSymbol[];
  dependencies: MagikDependency[];
}

export interface MagikPluginOptions {
  defaultPackage?: string;
  includeModuleDef?: boolean;
  extensions?: string[];
}

export type TokenType =
  | "keyword"
  | "symbol"
  | "identifier"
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
}
