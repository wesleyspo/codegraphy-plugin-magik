import { estimateMagikMappingConfidence } from "./confidence.js";
import { tokenizeMagik } from "./tokenizer.js";
import type {
  MagikDependency,
  MagikParseResult,
  MagikPluginOptions,
  MagikPragma,
  MagikSymbol,
  MagikSymbolKind,
  Token,
} from "./types.js";

const EXEMPLAR_DEFINERS = new Set([
  "def_slotted_exemplar",
  "def_indexed_exemplar",
]);

const SHARED_DEFINERS: Record<string, MagikSymbolKind> = {
  define_shared_constant: "shared_constant",
  define_shared_variable: "shared_variable",
  define_property: "property",
  define_slot_access: "slot_access",
  define_pseudo_slot: "pseudo_slot",
};

const METHOD_MODIFIERS = new Set(["_private", "_iter", "_abstract"]);

const LOCAL_DECLARATORS = new Set([
  "_local",
  "_constant",
  "_dynamic",
  "_import",
  "_optional",
  "_gather",
]);

const BLOCK_CLOSERS: Record<string, string> = {
  _block: "_endblock",
  _proc: "_endproc",
  _loop: "_endloop",
  _if: "_endif",
  _protect: "_endprotect",
  _try: "_endtry",
  _catch: "_endcatch",
  _lock: "_endlock",
};

const BLOCK_CLOSER_TO_OPENER: Record<string, string> = {
  _endblock: "_block",
  _endproc: "_proc",
  _endloop: "_loop",
  _endif: "_if",
  _endprotect: "_protect",
  _endtry: "_try",
  _endcatch: "_catch",
  _endlock: "_lock",
};

const DYNAMIC_DISPATCH = new Set([
  "perform",
  "perform_private",
  "perform_iter",
]);

const CALL_SKIP_RECEIVERS = new Set([
  "_unset",
  "_true",
  "_false",
  "_maybe",
  "_thisthread",
]);

const VISIBILITY_MARKERS = new Set([
  "public",
  "private",
  "readable",
  "writable",
  "writeable",
]);

const DEFINITION_STARTERS = new Set([
  "_method",
  "_endmethod",
  "_pragma",
  "_package",
  "_global",
  "_proc",
  "_private",
  "_iter",
  "_abstract",
]);

interface QualifiedName {
  packageName?: string;
  name: string;
  line: number;
  column: number;
}

interface InferredType {
  packageName: string;
  name: string;
}

interface OpenBlock {
  opener: string;
  closer: string;
  line: number;
}

interface CallableScope {
  symbol: MagikSymbol | undefined;
  locals: Set<string>;
  localTypes: Map<string, InferredType>;
  isMethod: boolean;
  isProc: boolean;
  blockBase: number;
  exemplar?: string;
  exemplarPackage?: string;
}

class TokenCursor {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  peek(offset = 0): Token | undefined {
    return this.tokens[this.index + offset];
  }

  next(): Token | undefined {
    const token = this.tokens[this.index];
    this.index += 1;
    return token;
  }

  get position(): number {
    return this.index;
  }

  seek(position: number): void {
    this.index = position;
  }

  eof(): boolean {
    return this.index >= this.tokens.length;
  }
}

function symbolId(packageName: string, name: string): string {
  return `${packageName}:${name}`;
}

function methodId(packageName: string, exemplar: string, methodName: string): string {
  return `${packageName}:${exemplar}.${methodName}`;
}

function clonePragma(pragma: MagikPragma | undefined): MagikPragma | undefined {
  if (!pragma) {
    return undefined;
  }
  const copy: MagikPragma = {};
  if (pragma.classifyLevel) {
    copy.classifyLevel = pragma.classifyLevel;
  }
  if (pragma.topics && pragma.topics.length > 0) {
    copy.topics = [...pragma.topics];
  }
  if (pragma.usage && pragma.usage.length > 0) {
    copy.usage = [...pragma.usage];
  }
  return copy.classifyLevel || copy.topics || copy.usage ? copy : undefined;
}

function readQualifiedName(cursor: TokenCursor): QualifiedName | undefined {
  const first = cursor.peek();
  if (!first) {
    return undefined;
  }

  if (first.type === "symbol" || first.type === "identifier") {
    const nameToken = cursor.next()!;
    const colon = cursor.peek();
    const after = cursor.peek(1);
    if (
      colon?.type === "colon" &&
      after &&
      (after.type === "identifier" || after.type === "symbol")
    ) {
      cursor.next();
      const second = cursor.next()!;
      return {
        packageName: nameToken.value,
        name: second.value,
        line: nameToken.line,
        column: nameToken.column,
      };
    }
    return {
      name: nameToken.value,
      line: nameToken.line,
      column: nameToken.column,
    };
  }

  return undefined;
}

function skipBalanced(cursor: TokenCursor, open: Token["type"], close: Token["type"]): Token | undefined {
  const start = cursor.peek();
  if (!start || start.type !== open) {
    return undefined;
  }
  cursor.next();
  let depth = 1;
  let last: Token | undefined = start;
  while (!cursor.eof() && depth > 0) {
    const token = cursor.next()!;
    last = token;
    if (token.type === open) {
      depth += 1;
    } else if (token.type === close) {
      depth -= 1;
    }
  }
  return last;
}

function skipUntilMatchingParen(cursor: TokenCursor): Token | undefined {
  return skipBalanced(cursor, "lparen", "rparen");
}

function collectBraceNames(cursor: TokenCursor): QualifiedName[] {
  const names: QualifiedName[] = [];
  if (cursor.peek()?.type !== "lbrace") {
    const single = readQualifiedName(cursor);
    if (single) {
      names.push(single);
    }
    return names;
  }

  cursor.next();
  while (!cursor.eof() && cursor.peek()?.type !== "rbrace") {
    const token = cursor.peek();
    if (!token) {
      break;
    }
    if (token.type === "comma") {
      cursor.next();
      continue;
    }
    if (token.type === "lbrace") {
      skipBalanced(cursor, "lbrace", "rbrace");
      continue;
    }
    const name = readQualifiedName(cursor);
    if (name) {
      names.push(name);
      continue;
    }
    cursor.next();
  }
  if (cursor.peek()?.type === "rbrace") {
    cursor.next();
  }
  return names;
}

function parsePragma(cursor: TokenCursor): MagikPragma {
  const pragma: MagikPragma = {};
  if (cursor.peek()?.type !== "lparen") {
    return pragma;
  }
  cursor.next();

  const topics: string[] = [];
  const usage: string[] = [];

  while (!cursor.eof() && cursor.peek()?.type !== "rparen") {
    const key = cursor.peek();
    if (!key) {
      break;
    }
    if (key.type === "comma") {
      cursor.next();
      continue;
    }

    if (key.type === "identifier" || key.type === "keyword" || key.type === "symbol") {
      const keyName = key.lower;
      cursor.next();
      if (cursor.peek()?.type === "other" && cursor.peek()?.value === "=") {
        cursor.next();
      }

      const values = readPragmaValues(cursor);
      if (keyName === "classify_level" && values[0]) {
        pragma.classifyLevel = values[0];
      } else if (keyName === "topic" || keyName === "topics") {
        topics.push(...values);
      } else if (keyName === "usage") {
        usage.push(...values);
      }
      continue;
    }

    cursor.next();
  }

  if (cursor.peek()?.type === "rparen") {
    cursor.next();
  }

  if (topics.length > 0) {
    pragma.topics = topics;
  }
  if (usage.length > 0) {
    pragma.usage = usage;
  }
  return pragma;
}

function readPragmaValues(cursor: TokenCursor): string[] {
  const values: string[] = [];
  const token = cursor.peek();
  if (!token) {
    return values;
  }

  if (token.type === "lbrace") {
    cursor.next();
    while (!cursor.eof() && cursor.peek()?.type !== "rbrace") {
      const current = cursor.peek();
      if (!current) {
        break;
      }
      if (current.type === "comma") {
        cursor.next();
        continue;
      }
      if (
        current.type === "identifier" ||
        current.type === "symbol" ||
        current.type === "keyword"
      ) {
        values.push(current.value);
      }
      cursor.next();
    }
    if (cursor.peek()?.type === "rbrace") {
      cursor.next();
    }
    return values;
  }

  if (
    token.type === "identifier" ||
    token.type === "symbol" ||
    token.type === "keyword"
  ) {
    values.push(token.value);
    cursor.next();
  }
  return values;
}

function collectParameterSignature(cursor: TokenCursor): { locals: Set<string>; signature: string } {
  const locals = new Set<string>();
  if (cursor.peek()?.type !== "lparen") {
    return { locals, signature: "" };
  }
  const parts: string[] = ["("];
  cursor.next();
  while (!cursor.eof() && cursor.peek()?.type !== "rparen") {
    const token = cursor.next()!;
    if (token.type === "identifier") {
      locals.add(token.lower);
    }
    if (token.type !== "doccomment") {
      parts.push(token.value);
    }
  }
  if (cursor.peek()?.type === "rparen") {
    cursor.next();
    parts.push(")");
  }
  return { locals, signature: parts.join("") };
}

function readMethodName(cursor: TokenCursor): { name: string; line: number; column: number } | undefined {
  const token = cursor.peek();
  if (!token) {
    return undefined;
  }

  if (token.type === "lbracket") {
    const line = token.line;
    const column = token.column;
    skipBalanced(cursor, "lbracket", "rbracket");
    if (cursor.peek()?.type === "assign") {
      const assign = cursor.next()!;
      return { name: assign.value === "^<<" ? "[]^<<" : "[]<<", line, column };
    }
    return { name: "[]", line, column };
  }

  if (token.type !== "identifier" && token.type !== "symbol") {
    return undefined;
  }

  const nameToken = cursor.next()!;
  let name = nameToken.value;
  if (cursor.peek()?.type === "assign") {
    const assign = cursor.next()!;
    name = `${name}${assign.value === "^<<" ? "^<<" : "<<"}`;
  }
  return { name, line: nameToken.line, column: nameToken.column };
}

function lastConsumedLine(cursor: TokenCursor, fallback: number): number {
  const previous = cursor.peek(-1);
  return previous?.line ?? fallback;
}

function skipDocComments(cursor: TokenCursor): string[] {
  const docs: string[] = [];
  while (cursor.peek()?.type === "doccomment") {
    docs.push(cursor.next()!.value);
  }
  return docs;
}

function isChainPredecessor(token: Token | undefined): boolean {
  if (!token) {
    return false;
  }
  return (
    token.type === "rparen" ||
    token.type === "rbracket" ||
    token.type === "rbrace" ||
    token.type === "identifier" ||
    token.type === "symbol" ||
    token.type === "literal"
  );
}

function isImplicitSelfDot(cursor: TokenCursor): boolean {
  const dot = cursor.peek();
  if (!dot || dot.type !== "dot") {
    return false;
  }
  const previous = cursor.peek(-1);
  if (!previous || previous.line < dot.line) {
    return true;
  }
  return !isChainPredecessor(previous);
}

function isDollar(token: Token | undefined): boolean {
  return token?.type === "other" && token.value === "$";
}

function isDefinitionBoundary(token: Token | undefined): boolean {
  if (!token) {
    return true;
  }
  if (isDollar(token)) {
    return true;
  }
  if (token.type === "keyword" && DEFINITION_STARTERS.has(token.lower)) {
    return true;
  }
  if (token.type === "identifier" && EXEMPLAR_DEFINERS.has(token.lower)) {
    return true;
  }
  if (token.type === "identifier" && token.lower === "def_mixin") {
    return true;
  }
  return false;
}

function countBracketAnomalies(tokens: Token[]): number {
  let parens = 0;
  let braces = 0;
  let brackets = 0;
  let anomalies = 0;
  for (const token of tokens) {
    if (token.type === "lparen") {
      parens += 1;
    } else if (token.type === "rparen") {
      if (parens === 0) {
        anomalies += 1;
      } else {
        parens -= 1;
      }
    } else if (token.type === "lbrace") {
      braces += 1;
    } else if (token.type === "rbrace") {
      if (braces === 0) {
        anomalies += 1;
      } else {
        braces -= 1;
      }
    } else if (token.type === "lbracket") {
      brackets += 1;
    } else if (token.type === "rbracket") {
      if (brackets === 0) {
        anomalies += 1;
      } else {
        brackets -= 1;
      }
    }
  }
  return anomalies + parens + braces + brackets;
}

function hasExecutableContent(tokens: Token[]): boolean {
  let sawPackage = false;
  for (const token of tokens) {
    if (token.type === "doccomment") {
      continue;
    }
    if (token.type === "keyword" && token.lower === "_package") {
      sawPackage = true;
      continue;
    }
    if (sawPackage && (token.type === "identifier" || token.type === "symbol")) {
      sawPackage = false;
      continue;
    }
    if (isDollar(token)) {
      continue;
    }
    return true;
  }
  return false;
}

function readProcLabel(cursor: TokenCursor): string | undefined {
  const at = cursor.peek();
  if (at?.type === "other" && at.value === "@") {
    cursor.next();
    const name = cursor.peek();
    if (name && (name.type === "identifier" || name.type === "symbol")) {
      cursor.next();
      return name.value;
    }
  }
  return undefined;
}

/**
 * Parse a Magik source file into symbols, dependencies, and mapping confidence.
 */
export function parseMagikFile(
  filePath: string,
  content: string,
  options: MagikPluginOptions = {},
): MagikParseResult {
  const tokens = tokenizeMagik(content);
  const cursor = new TokenCursor(tokens);

  let currentPackage = options.defaultPackage ?? "user";
  let pendingPragma: MagikPragma | undefined;
  let pendingDocs: string[] = [];
  let attemptedDefinitions = 0;
  let dynamicDispatchCount = 0;
  let unresolvedReceivers = 0;
  let unclosedBlocks = 0;
  let syntaxAnomalies = countBracketAnomalies(tokens);
  let callCount = 0;

  const symbols: MagikSymbol[] = [];
  const dependencies: MagikDependency[] = [];
  const seenEdges = new Set<string>();
  const knownTypes = new Map<string, string>();
  const knownGlobals = new Set<string>();
  const blockStack: OpenBlock[] = [];
  const scopes: CallableScope[] = [];

  const currentScope = (): CallableScope | undefined => scopes[scopes.length - 1];
  const currentScopeId = (): string | undefined => currentScope()?.symbol?.id;

  const emitSymbol = (symbol: MagikSymbol): void => {
    symbols.push(symbol);
    if (symbol.kind === "exemplar" || symbol.kind === "mixin") {
      knownTypes.set(symbol.name.toLowerCase(), symbol.packageName);
    }
    if (symbol.kind === "global") {
      knownGlobals.add(symbol.name.toLowerCase());
    }
  };

  const emitEdge = (edge: MagikDependency): void => {
    const key = `${edge.sourceId}|${edge.kind}|${edge.targetId}|${edge.variant ?? ""}|${edge.line}`;
    if (seenEdges.has(key)) {
      return;
    }
    seenEdges.add(key);
    dependencies.push(edge);
  };

  const takePragma = (): MagikPragma | undefined => {
    const pragma = clonePragma(pendingPragma);
    pendingPragma = undefined;
    return pragma;
  };

  const takeDocs = (): string | undefined => {
    if (pendingDocs.length === 0) {
      return undefined;
    }
    const text = pendingDocs.join("\n").trim();
    pendingDocs = [];
    return text.length > 0 ? text : undefined;
  };

  const resolvePackage = (explicit: string | undefined, fallback: string): string =>
    explicit && explicit.length > 0 ? explicit : fallback;

  const decorateSymbol = (
    symbol: MagikSymbol,
    extras: {
      startColumn?: number;
      signature?: string;
      containerId?: string;
    } = {},
  ): MagikSymbol => {
    symbol.qualifiedName = symbol.id;
    symbol.visibility = symbol.isPrivate ? "private" : "public";
    if (extras.startColumn !== undefined) {
      symbol.startColumn = extras.startColumn;
    }
    if (extras.signature) {
      symbol.signature = extras.signature;
    }
    if (extras.containerId) {
      symbol.containerId = extras.containerId;
    }
    const docs = takeDocs();
    if (docs) {
      symbol.docComment = docs;
    }
    return symbol;
  };

  const markUnclosed = (symbol: MagikSymbol | undefined, line: number): void => {
    unclosedBlocks += 1;
    if (symbol) {
      symbol.endLine = Math.max(symbol.endLine, line);
    }
  };

  const closeBlocksUntil = (predicate: (block: OpenBlock) => boolean, line: number): void => {
    while (blockStack.length > 0 && !predicate(blockStack[blockStack.length - 1]!)) {
      const leftover = blockStack.pop()!;
      markUnclosed(currentScope()?.symbol, Math.max(line, leftover.line));
    }
  };

  const closeBlocksToBase = (blockBase: number, line: number): void => {
    while (blockStack.length > blockBase) {
      const leftover = blockStack.pop()!;
      markUnclosed(currentScope()?.symbol, Math.max(line, leftover.line));
    }
  };

  const closeOpenMethod = (endLine: number, unmatched: boolean): void => {
    const scope = currentScope();
    if (!scope?.isMethod) {
      return;
    }
    closeBlocksToBase(scope.blockBase, endLine);
    if (scope.symbol) {
      scope.symbol.endLine = Math.max(scope.symbol.endLine, endLine);
    }
    if (unmatched) {
      unclosedBlocks += 1;
    }
    scopes.pop();
  };

  const closeOpenProc = (endLine: number, unmatched: boolean): void => {
    const scope = currentScope();
    if (!scope?.isProc) {
      return;
    }
    closeBlocksToBase(scope.blockBase, endLine);
    if (scope.symbol) {
      scope.symbol.endLine = Math.max(scope.symbol.endLine, endLine);
    }
    if (unmatched) {
      unclosedBlocks += 1;
    }
    scopes.pop();
  };

  const recoverBeforeMethod = (line: number): void => {
    while (currentScope()?.isProc) {
      closeOpenProc(Math.max(line - 1, currentScope()?.symbol?.startLine ?? line), true);
    }
    if (currentScope()?.isMethod) {
      closeOpenMethod(Math.max(line - 1, currentScope()?.symbol?.startLine ?? line), true);
    }
  };

  const addLocal = (name: string, inferred?: InferredType): void => {
    const scope = currentScope();
    if (!scope) {
      return;
    }
    scope.locals.add(name.toLowerCase());
    if (inferred) {
      scope.localTypes.set(name.toLowerCase(), inferred);
    }
  };

  const inferAssignedType = (): InferredType | undefined => {
    const start = cursor.position;
    const token = cursor.peek();
    if (!token) {
      return undefined;
    }

    if (token.type === "keyword" && (token.lower === "_clone" || token.lower === "_self")) {
      const next = cursor.peek(1);
      if (next && (next.type === "dot" || next.type === "lbracket")) {
        return undefined;
      }
      const scope = currentScope();
      if (scope?.exemplar) {
        return {
          packageName: scope.exemplarPackage ?? currentPackage,
          name: scope.exemplar,
        };
      }
      return undefined;
    }

    const receiver = readQualifiedName(cursor);
    if (!receiver) {
      cursor.seek(start);
      return undefined;
    }

    const lower = receiver.name.toLowerCase();
    const scopedType = currentScope()?.localTypes.get(lower);
    if (scopedType && cursor.peek()?.type !== "dot") {
      cursor.seek(start);
      return scopedType;
    }

    if (cursor.peek()?.type === "dot") {
      cursor.next();
      const method = cursor.peek();
      cursor.seek(start);
      if (method && (method.type === "identifier" || method.type === "symbol")) {
        const methodName = method.lower;
        if (methodName === "new" || methodName === "clone" || methodName.startsWith("new_")) {
          return {
            packageName: resolvePackage(
              receiver.packageName,
              knownTypes.get(lower) ?? currentPackage,
            ),
            name: receiver.name,
          };
        }
      }
      return undefined;
    }

    cursor.seek(start);
    if (knownTypes.has(lower) || receiver.packageName) {
      return {
        packageName: resolvePackage(
          receiver.packageName,
          knownTypes.get(lower) ?? currentPackage,
        ),
        name: receiver.name,
      };
    }
    return scopedType;
  };

  const consumeExpressionEndLine = (fallback: number): number => {
    let depth = 0;
    let lastLine = fallback;
    while (!cursor.eof()) {
      const token = cursor.peek();
      if (!token) {
        break;
      }
      if (depth === 0 && isDefinitionBoundary(token)) {
        break;
      }
      cursor.next();
      lastLine = token.line;
      if (token.type === "lparen" || token.type === "lbrace" || token.type === "lbracket") {
        depth += 1;
      } else if (token.type === "rparen" || token.type === "rbrace" || token.type === "rbracket") {
        depth = Math.max(0, depth - 1);
        if (depth === 0 && (token.type === "rparen" || token.type === "rbrace")) {
          const next = cursor.peek();
          if (!next || isDefinitionBoundary(next) || next.line > token.line) {
            break;
          }
        }
      }
    }
    return lastLine;
  };

  const skipUntilCurrentCall = (): boolean => {
    if (cursor.peek()?.type === "rparen") {
      cursor.next();
      return true;
    }
    let depth = 1;
    while (!cursor.eof() && depth > 0) {
      const upcoming = cursor.peek();
      if (depth === 1 && isDefinitionBoundary(upcoming) && upcoming?.type !== "rparen") {
        syntaxAnomalies += 1;
        return false;
      }
      const token = cursor.next()!;
      if (token.type === "lparen") {
        depth += 1;
      } else if (token.type === "rparen") {
        depth -= 1;
      }
    }
    if (depth > 0) {
      syntaxAnomalies += 1;
      return false;
    }
    return true;
  };

  const readVisibilityFromCall = (): "public" | "private" | undefined => {
    const start = cursor.position;
    let visibility: "public" | "private" | undefined;
    let depth = 1;
    while (!cursor.eof() && depth > 0) {
      const token = cursor.next()!;
      if (token.type === "lparen") {
        depth += 1;
      } else if (token.type === "rparen") {
        depth -= 1;
      } else if (token.type === "symbol" && VISIBILITY_MARKERS.has(token.lower)) {
        visibility = token.lower === "private" ? "private" : "public";
      }
    }
    cursor.seek(start);
    return visibility;
  };

  while (!cursor.eof()) {
    const token = cursor.peek();
    if (!token) {
      break;
    }

    if (token.type === "doccomment") {
      pendingDocs.push(token.value);
      cursor.next();
      continue;
    }

    if (token.type === "keyword" && token.lower === "_package") {
      cursor.next();
      const pkg = cursor.peek();
      if (pkg && (pkg.type === "identifier" || pkg.type === "symbol")) {
        currentPackage = pkg.value;
        cursor.next();
      }
      pendingDocs = [];
      continue;
    }

    if (token.type === "keyword" && token.lower === "_pragma") {
      cursor.next();
      pendingPragma = parsePragma(cursor);
      continue;
    }

    if (token.type === "keyword" && token.lower === "_global") {
      parseGlobal();
      continue;
    }

    if (token.type === "keyword" && METHOD_MODIFIERS.has(token.lower)) {
      const modifiers = { isPrivate: false, isIter: false, isAbstract: false };
      const startLine = token.line;
      while (cursor.peek()?.type === "keyword" && METHOD_MODIFIERS.has(cursor.peek()!.lower)) {
        const modifier = cursor.next()!;
        if (modifier.lower === "_private") {
          modifiers.isPrivate = true;
        } else if (modifier.lower === "_iter") {
          modifiers.isIter = true;
        } else if (modifier.lower === "_abstract") {
          modifiers.isAbstract = true;
        }
      }
      if (cursor.peek()?.type === "keyword" && cursor.peek()?.lower === "_method") {
        recoverBeforeMethod(startLine);
        parseMethod(modifiers, startLine);
        continue;
      }
      if (cursor.peek()?.type === "keyword" && cursor.peek()?.lower === "_proc") {
        parseProc({
          modifiers,
          startLine,
          asScope: scopes.length === 0,
        });
        continue;
      }
      continue;
    }

    if (token.type === "keyword" && token.lower === "_method") {
      recoverBeforeMethod(token.line);
      parseMethod({ isPrivate: false, isIter: false, isAbstract: false }, token.line);
      continue;
    }

    if (token.type === "keyword" && token.lower === "_endmethod") {
      const end = cursor.next()!;
      if (currentScope()?.isMethod) {
        closeBlocksUntil(() => false, end.line);
        closeOpenMethod(end.line, false);
      } else {
        unclosedBlocks += 1;
        syntaxAnomalies += 1;
      }
      pendingDocs = [];
      continue;
    }

    if (token.type === "keyword" && token.lower === "_proc") {
      parseProc({
        modifiers: { isPrivate: false, isIter: false, isAbstract: false },
        startLine: token.line,
        asScope: scopes.length === 0,
      });
      continue;
    }

    if (token.type === "keyword" && token.lower === "_endproc") {
      const end = cursor.next()!;
      const hasProc = blockStack.some((block) => block.opener === "_proc");
      if (hasProc) {
        closeBlocksUntil((block) => block.opener === "_proc", end.line);
        blockStack.pop();
      } else {
        unclosedBlocks += 1;
        syntaxAnomalies += 1;
      }
      if (currentScope()?.isProc) {
        closeOpenProc(end.line, false);
      }
      continue;
    }

    if (token.type === "keyword" && (token.lower === "_try" || token.lower === "_catch")) {
      parseConditionBinder(token.lower);
      continue;
    }

    if (token.type === "keyword" && BLOCK_CLOSERS[token.lower]) {
      openBlock(token);
      continue;
    }

    if (token.type === "keyword" && BLOCK_CLOSER_TO_OPENER[token.lower]) {
      closeBlock(token);
      continue;
    }

    if (token.type === "keyword" && token.lower === "_for") {
      parseForLocals();
      continue;
    }

    if (token.type === "keyword" && token.lower === "_handling") {
      cursor.next();
      continue;
    }

    if (
      currentScope() &&
      token.type === "keyword" &&
      LOCAL_DECLARATORS.has(token.lower)
    ) {
      parseLocalDeclaration();
      continue;
    }

    if (currentScope() && token.type === "identifier" && cursor.peek(1)?.type === "assign") {
      parseImplicitAssignment();
      continue;
    }

    if (token.type === "identifier" && EXEMPLAR_DEFINERS.has(token.lower)) {
      parseExemplar();
      continue;
    }

    if (token.type === "identifier" && token.lower === "def_mixin") {
      parseMixin();
      continue;
    }

    if (token.type === "identifier" || token.type === "keyword") {
      const saved = cursor.position;
      const receiver = readQualifiedName(cursor);
      if (
        receiver &&
        cursor.peek()?.type === "dot" &&
        cursor.peek(1)?.type === "identifier" &&
        SHARED_DEFINERS[cursor.peek(1)!.lower]
      ) {
        cursor.next();
        const definer = cursor.next()!;
        parseSharedDefinition(receiver, SHARED_DEFINERS[definer.lower]!, definer.line, definer.value);
        continue;
      }
      cursor.seek(saved);
    }

    if (currentScopeId()) {
      if (tryEmitCall()) {
        continue;
      }
      if (tryEmitSlotAssignment()) {
        continue;
      }
    }

    pendingDocs = [];
    cursor.next();
  }

  while (currentScope()?.isProc) {
    closeOpenProc(lastConsumedLine(cursor, currentScope()?.symbol?.startLine ?? 1), true);
  }
  while (currentScope()?.isMethod) {
    closeOpenMethod(lastConsumedLine(cursor, currentScope()?.symbol?.startLine ?? 1), true);
  }
  if (blockStack.length > 0) {
    unclosedBlocks += blockStack.length;
    blockStack.length = 0;
  }

  const mappedDefinitions = symbols.length;
  const pragmaCount = symbols.filter((symbol) => symbol.pragma).length;
  const executable = hasExecutableContent(tokens);
  const unmappedExecutable = mappedDefinitions === 0 && executable ? 1 : 0;
  const confidence = estimateMagikMappingConfidence(
    {
      totalDefinitions: Math.max(attemptedDefinitions, mappedDefinitions, unmappedExecutable),
      mappedDefinitions,
      dynamicDispatchCount,
      unresolvedReceivers,
      unclosedBlocks,
      pragmaCoverage:
        mappedDefinitions === 0 ? 1 : Number((pragmaCount / mappedDefinitions).toFixed(2)),
      syntaxAnomalies,
      callCount,
      unmappedExecutable,
    },
    options.confidenceThresholds,
  );

  return {
    filePath,
    packageName: currentPackage,
    symbols,
    dependencies,
    confidence,
  };

  function openBlock(token: Token): void {
    const closer = BLOCK_CLOSERS[token.lower];
    if (!closer) {
      cursor.next();
      return;
    }
    blockStack.push({ opener: token.lower, closer, line: token.line });
    cursor.next();
  }

  function closeBlock(token: Token): void {
    const expectedOpener = BLOCK_CLOSER_TO_OPENER[token.lower];
    cursor.next();
    if (!expectedOpener) {
      return;
    }
    const top = blockStack[blockStack.length - 1];
    if (top?.opener === expectedOpener) {
      blockStack.pop();
      return;
    }
    const matchIndex = [...blockStack].reverse().findIndex((block) => block.opener === expectedOpener);
    if (matchIndex === -1) {
      unclosedBlocks += 1;
      syntaxAnomalies += 1;
      return;
    }
    const removeCount = matchIndex + 1;
    for (let i = 0; i < removeCount; i += 1) {
      const leftover = blockStack.pop();
      if (leftover && leftover.opener !== expectedOpener) {
        markUnclosed(currentScope()?.symbol, token.line);
      }
    }
  }

  function parseForLocals(): void {
    cursor.next();
    while (!cursor.eof()) {
      const current = cursor.peek();
      if (!current || current.lower === "_over" || current.lower === "_loop") {
        break;
      }
      if (current.type === "identifier") {
        addLocal(current.value);
      }
      cursor.next();
    }
  }

  function parseConditionBinder(_keyword: string): void {
    const opener = cursor.next()!;
    const closer = BLOCK_CLOSERS[opener.lower];
    if (closer) {
      blockStack.push({ opener: opener.lower, closer, line: opener.line });
    }
    if (cursor.peek()?.type === "keyword" && cursor.peek()?.lower === "_with") {
      cursor.next();
      const binder = cursor.peek();
      if (binder?.type === "identifier") {
        addLocal(binder.value);
        cursor.next();
      }
    }
  }

  function parseLocalDeclaration(): void {
    cursor.next();
    const names: string[] = [];
    while (cursor.peek()?.type === "identifier" || cursor.peek()?.type === "comma") {
      const local = cursor.next()!;
      if (local.type === "identifier") {
        names.push(local.value);
        addLocal(local.value);
      }
    }
    if (names.length === 1 && cursor.peek()?.type === "assign") {
      cursor.next();
      const inferred = inferAssignedType();
      if (inferred) {
        addLocal(names[0]!, inferred);
      }
    }
  }

  function parseImplicitAssignment(): void {
    const nameToken = cursor.next()!;
    cursor.next();
    addLocal(nameToken.value);
    const inferred = inferAssignedType();
    if (inferred) {
      addLocal(nameToken.value, inferred);
    }
  }

  function parseGlobal(): void {
    attemptedDefinitions += 1;
    const start = cursor.next()!;
    const nameToken = cursor.peek();
    if (!nameToken || (nameToken.type !== "identifier" && nameToken.type !== "symbol")) {
      syntaxAnomalies += 1;
      return;
    }
    cursor.next();
    const pragma = takePragma();
    const symbol = decorateSymbol(
      {
        id: symbolId(currentPackage, nameToken.value),
        name: nameToken.value,
        packageName: currentPackage,
        kind: "global",
        line: nameToken.line,
        startLine: start.line,
        endLine: nameToken.line,
        ...(pragma ? { pragma } : {}),
      },
      {
        startColumn: start.column,
        signature: `_global ${nameToken.value}`,
      },
    );
    emitSymbol(symbol);

    if (cursor.peek()?.type !== "assign") {
      return;
    }
    cursor.next();

    const modifiers = { isPrivate: false, isIter: false, isAbstract: false };
    while (cursor.peek()?.type === "keyword" && METHOD_MODIFIERS.has(cursor.peek()!.lower)) {
      const modifier = cursor.next()!;
      if (modifier.lower === "_private") {
        modifiers.isPrivate = true;
        symbol.isPrivate = true;
        symbol.visibility = "private";
      } else if (modifier.lower === "_iter") {
        modifiers.isIter = true;
        symbol.isIter = true;
      } else if (modifier.lower === "_abstract") {
        modifiers.isAbstract = true;
        symbol.isAbstract = true;
      }
    }

    if (cursor.peek()?.type === "keyword" && cursor.peek()?.lower === "_proc") {
      parseProc({
        modifiers,
        startLine: start.line,
        asScope: true,
        existingSymbol: symbol,
      });
      return;
    }

    symbol.endLine = consumeExpressionEndLine(nameToken.line);
  }

  function parseProc(options: {
    modifiers: { isPrivate: boolean; isIter: boolean; isAbstract: boolean };
    startLine: number;
    asScope: boolean;
    existingSymbol?: MagikSymbol;
  }): void {
    const procKeyword = cursor.next()!;
    blockStack.push({ opener: "_proc", closer: "_endproc", line: procKeyword.line });
    const label = readProcLabel(cursor);
    const params = collectParameterSignature(cursor);

    let symbol = options.existingSymbol;
    if (!symbol && options.asScope && (label || options.modifiers.isPrivate || options.modifiers.isIter)) {
      attemptedDefinitions += 1;
      const name = label ?? `anonymous_proc_${procKeyword.line}`;
      const pragma = takePragma();
      symbol = decorateSymbol(
        {
          id: symbolId(currentPackage, name),
          name,
          packageName: currentPackage,
          kind: "global",
          line: procKeyword.line,
          startLine: options.startLine,
          endLine: procKeyword.line,
          ...(pragma ? { pragma } : {}),
        },
        {
          startColumn: procKeyword.column,
        },
      );
      emitSymbol(symbol);
    }

    if (symbol) {
      const modifierPrefix = [
        options.modifiers.isPrivate ? "_private" : "",
        options.modifiers.isIter ? "_iter" : "",
        options.modifiers.isAbstract ? "_abstract" : "",
      ]
        .filter(Boolean)
        .join(" ");
      symbol.signature = `${modifierPrefix ? `${modifierPrefix} ` : ""}_global ${symbol.name} << _proc${
        label ? ` @${label}` : ""
      }${params.signature}`;
      if (options.modifiers.isPrivate) {
        symbol.isPrivate = true;
        symbol.visibility = "private";
      }
      if (options.modifiers.isIter) {
        symbol.isIter = true;
      }
    }

    const parent = currentScope();
    const locals = new Set(parent?.locals ?? []);
    for (const local of params.locals) {
      locals.add(local);
    }
    const localTypes = new Map(parent?.localTypes ?? []);

    if (options.asScope || symbol) {
      scopes.push({
        symbol,
        locals,
        localTypes,
        isMethod: false,
        isProc: true,
        blockBase: blockStack.length - 1,
        exemplar: parent?.exemplar,
        exemplarPackage: parent?.exemplarPackage,
      });
      return;
    }

    scopes.push({
      symbol: parent?.symbol,
      locals,
      localTypes,
      isMethod: false,
      isProc: true,
      blockBase: blockStack.length - 1,
      exemplar: parent?.exemplar,
      exemplarPackage: parent?.exemplarPackage,
    });
  }

  function parseExemplar(): void {
    attemptedDefinitions += 1;
    const definer = cursor.next()!;
    if (cursor.peek()?.type !== "lparen") {
      syntaxAnomalies += 1;
      return;
    }
    cursor.next();
    skipDocComments(cursor);
    const name = readQualifiedName(cursor);
    if (!name) {
      skipUntilMatchingParen(cursor);
      syntaxAnomalies += 1;
      return;
    }

    const packageName = resolvePackage(name.packageName, currentPackage);
    const pragma = takePragma();
    const symbol = decorateSymbol(
      {
        id: symbolId(packageName, name.name),
        name: name.name,
        packageName,
        kind: "exemplar",
        line: name.line,
        startLine: definer.line,
        endLine: name.line,
        ...(pragma ? { pragma } : {}),
      },
      {
        startColumn: definer.column,
        signature: `${definer.value}(:${name.name})`,
      },
    );
    emitSymbol(symbol);

    if (cursor.peek()?.type === "comma") {
      cursor.next();
    }
    if (cursor.peek()?.type === "lbrace") {
      skipBalanced(cursor, "lbrace", "rbrace");
    } else {
      while (
        !cursor.eof() &&
        cursor.peek()?.type !== "comma" &&
        cursor.peek()?.type !== "rparen"
      ) {
        cursor.next();
      }
    }

    if (cursor.peek()?.type === "comma") {
      cursor.next();
      const parents = collectBraceNames(cursor);
      for (const parent of parents) {
        const parentPackage = resolvePackage(parent.packageName, packageName);
        emitEdge({
          sourceId: symbolId(packageName, name.name),
          targetId: symbolId(parentPackage, parent.name),
          kind: "inherits",
          line: parent.line,
        });
        knownTypes.set(parent.name.toLowerCase(), parentPackage);
      }
    }

    skipUntilCurrentCall();
    symbol.endLine = lastConsumedLine(cursor, symbol.startLine);
  }

  function parseMixin(): void {
    attemptedDefinitions += 1;
    const definer = cursor.next()!;
    if (cursor.peek()?.type !== "lparen") {
      syntaxAnomalies += 1;
      return;
    }
    cursor.next();
    skipDocComments(cursor);
    const name = readQualifiedName(cursor);
    if (!name) {
      skipUntilMatchingParen(cursor);
      syntaxAnomalies += 1;
      return;
    }

    const packageName = resolvePackage(name.packageName, currentPackage);
    const pragma = takePragma();
    const symbol = decorateSymbol(
      {
        id: symbolId(packageName, name.name),
        name: name.name,
        packageName,
        kind: "mixin",
        line: name.line,
        startLine: definer.line,
        endLine: name.line,
        ...(pragma ? { pragma } : {}),
      },
      {
        startColumn: definer.column,
        signature: `def_mixin(:${name.name})`,
      },
    );
    emitSymbol(symbol);

    if (cursor.peek()?.type === "comma") {
      cursor.next();
      const parents = collectBraceNames(cursor);
      for (const parent of parents) {
        const parentPackage = resolvePackage(parent.packageName, packageName);
        emitEdge({
          sourceId: symbolId(packageName, name.name),
          targetId: symbolId(parentPackage, parent.name),
          kind: "inherits",
          line: parent.line,
        });
      }
    }

    if (cursor.peek()?.type === "rparen") {
      cursor.next();
    } else {
      skipUntilMatchingParen(cursor);
    }
    symbol.endLine = lastConsumedLine(cursor, symbol.startLine);
  }

  function parseMethod(
    modifiers: {
      isPrivate: boolean;
      isIter: boolean;
      isAbstract: boolean;
    },
    startLine: number,
  ): void {
    attemptedDefinitions += 1;
    const methodKeyword = cursor.next()!;
    const receiver = readQualifiedName(cursor);
    if (!receiver) {
      syntaxAnomalies += 1;
      return;
    }

    let methodName: { name: string; line: number; column: number } | undefined;
    if (cursor.peek()?.type === "dot") {
      cursor.next();
      methodName = readMethodName(cursor);
    } else if (cursor.peek()?.type === "lbracket") {
      methodName = readMethodName(cursor);
    }

    if (!methodName) {
      syntaxAnomalies += 1;
      return;
    }

    const packageName = resolvePackage(receiver.packageName, currentPackage);
    const id = methodId(packageName, receiver.name, methodName.name);
    const pragma = takePragma();
    const params = collectParameterSignature(cursor);
    const modifierPrefix = [
      modifiers.isPrivate ? "_private" : "",
      modifiers.isIter ? "_iter" : "",
      modifiers.isAbstract ? "_abstract" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const symbol = decorateSymbol(
      {
        id,
        name: `${receiver.name}.${methodName.name}`,
        packageName,
        kind: "method",
        line: methodName.line || methodKeyword.line,
        startLine,
        endLine: methodName.line || methodKeyword.line,
        ...(pragma ? { pragma } : {}),
      },
      {
        startColumn: methodName.column,
        signature: `${modifierPrefix ? `${modifierPrefix} ` : ""}_method ${receiver.name}.${methodName.name}${params.signature}`,
        containerId: symbolId(packageName, receiver.name),
      },
    );
    if (modifiers.isPrivate) {
      symbol.isPrivate = true;
      symbol.visibility = "private";
    }
    if (modifiers.isIter) {
      symbol.isIter = true;
    }
    if (modifiers.isAbstract) {
      symbol.isAbstract = true;
    }
    if (methodName.name.endsWith("<<")) {
      const valueParam = cursor.peek();
      if (valueParam?.type === "identifier") {
        params.locals.add(valueParam.lower);
        cursor.next();
      }
    }
    emitSymbol(symbol);
    emitEdge({
      sourceId: symbolId(packageName, receiver.name),
      targetId: id,
      kind: "defines_method",
      line: methodKeyword.line,
    });
    knownTypes.set(receiver.name.toLowerCase(), packageName);

    scopes.push({
      symbol,
      locals: params.locals,
      localTypes: new Map(),
      isMethod: true,
      isProc: false,
      blockBase: blockStack.length,
      exemplar: receiver.name,
      exemplarPackage: packageName,
    });
  }

  function parseSharedDefinition(
    receiver: QualifiedName,
    kind: MagikSymbolKind,
    line: number,
    definerName: string,
  ): void {
    attemptedDefinitions += 1;
    if (cursor.peek()?.type === "lparen") {
      cursor.next();
    } else {
      syntaxAnomalies += 1;
      return;
    }
    const inlineDocs = skipDocComments(cursor);
    const nameToken = cursor.peek();
    const name = readQualifiedName(cursor);
    if (!name || nameToken?.type !== "symbol" || VISIBILITY_MARKERS.has(name.name.toLowerCase())) {
      skipUntilCurrentCall();
      syntaxAnomalies += 1;
      return;
    }
    const visibility = readVisibilityFromCall();
    const packageName = resolvePackage(receiver.packageName, currentPackage);
    const pragma = takePragma();
    if (inlineDocs.length > 0 && pendingDocs.length === 0) {
      pendingDocs = inlineDocs;
    }
    const symbol = decorateSymbol(
      {
        id: `${packageName}:${receiver.name}.${name.name}`,
        name: `${receiver.name}.${name.name}`,
        packageName,
        kind,
        line: name.line || line,
        startLine: receiver.line,
        endLine: name.line || line,
        ...(pragma ? { pragma } : {}),
      },
      {
        signature: `${receiver.name}.${definerName}(:${name.name})`,
        containerId: symbolId(packageName, receiver.name),
      },
    );
    if (visibility) {
      symbol.visibility = visibility;
      if (visibility === "private") {
        symbol.isPrivate = true;
      }
    }
    emitSymbol(symbol);
    knownTypes.set(receiver.name.toLowerCase(), packageName);
    skipUntilCurrentCall();
    symbol.endLine = lastConsumedLine(cursor, symbol.startLine);
  }

  function tryEmitSlotAssignment(): boolean {
    const start = cursor.position;
    const token = cursor.peek();
    const scope = currentScope();
    if (!token || !scope?.symbol) {
      return false;
    }

    if (token.type === "dot") {
      if (!isImplicitSelfDot(cursor)) {
        const previous = cursor.peek(-1);
        cursor.next();
        const slot = readMethodName(cursor);
        if (slot?.name.endsWith("<<")) {
          const receiverLabel = previous?.type === "identifier" ? previous.value : "chain";
          emitEdge({
            sourceId: scope.symbol.id,
            targetId: `var:${receiverLabel}.${slot.name}`,
            kind: "calls",
            line: slot.line,
            variant: "assignment",
          });
          return true;
        }
        cursor.seek(start);
        return false;
      }
      cursor.next();
      const slot = readMethodName(cursor);
      if (slot && slot.name.endsWith("<<")) {
        const pkg = scope.exemplarPackage ?? currentPackage;
        const exemplar = scope.exemplar ?? "_self";
        emitEdge({
          sourceId: scope.symbol.id,
          targetId: methodId(pkg, exemplar, slot.name),
          kind: "calls",
          line: slot.line,
          variant: "assignment",
        });
        return true;
      }
      cursor.seek(start);
      return false;
    }

    if (token.type === "identifier" || token.type === "keyword") {
      const receiver = readQualifiedName(cursor);
      if (receiver && cursor.peek()?.type === "dot" && cursor.peek()!.line === receiver.line) {
        cursor.next();
        const slot = readMethodName(cursor);
        if (slot?.name.endsWith("<<")) {
          const resolved = resolveReceiver(receiver);
          emitEdge({
            sourceId: scope.symbol.id,
            targetId: resolved.targetPrefix + slot.name,
            kind: "calls",
            line: slot.line,
            variant: "assignment",
          });
          return true;
        }
      }
      cursor.seek(start);
    }

    return false;
  }

  function tryEmitCall(): boolean {
    const start = cursor.position;
    const token = cursor.peek();
    const scope = currentScope();
    if (!token || !scope?.symbol) {
      return false;
    }

    if (
      token.type === "identifier" &&
      (DYNAMIC_DISPATCH.has(token.lower) ||
        token.lower === "!perform" ||
        token.lower.endsWith("!perform")) &&
      cursor.peek(1)?.type === "lparen"
    ) {
      const pkg = scope.exemplarPackage ?? currentPackage;
      const exemplar = scope.exemplar ?? scope.symbol.name;
      return emitDynamicDispatch(undefined, {
        packageName: pkg,
        exemplar,
        targetPrefix: `${pkg}:${exemplar}.`,
        unresolved: false,
      });
    }

    if (token.type === "dot") {
      const previous = cursor.peek(-1);
      const implicitSelf = isImplicitSelfDot(cursor);
      cursor.next();
      const method = readMethodName(cursor);
      if (!method) {
        cursor.seek(start);
        return false;
      }

      if (!implicitSelf) {
        const receiverLabel =
          previous?.type === "identifier" ? previous.value : "chain";
        if (DYNAMIC_DISPATCH.has(method.name.toLowerCase()) && cursor.peek()?.type === "lparen") {
          return emitDynamicDispatch(undefined, {
            packageName: currentPackage,
            exemplar: receiverLabel,
            targetPrefix: `var:${receiverLabel}.`,
            unresolved: false,
            variant: "variable",
          });
        }
        if (isCallSite(method.name)) {
          emitCallEdge(
            scope.symbol.id,
            `var:${receiverLabel}.${method.name}`,
            method.line,
            method.name,
            "variable",
          );
          return true;
        }
        cursor.seek(start);
        return false;
      }

      if (DYNAMIC_DISPATCH.has(method.name.toLowerCase()) && cursor.peek()?.type === "lparen") {
        cursor.seek(start);
        cursor.next();
        const pkg = scope.exemplarPackage ?? currentPackage;
        const exemplar = scope.exemplar ?? scope.symbol.name;
        return emitDynamicDispatch(undefined, {
          packageName: pkg,
          exemplar,
          targetPrefix: `${pkg}:${exemplar}.`,
          unresolved: false,
        });
      }
      if (isCallSite(method.name)) {
        const pkg = scope.exemplarPackage ?? currentPackage;
        const exemplar = scope.exemplar ?? "_self";
        emitCallEdge(scope.symbol.id, methodId(pkg, exemplar, method.name), method.line, method.name);
        return true;
      }
      if (cursor.peek()?.type === "dot" && cursor.peek()!.line === method.line) {
        cursor.next();
        const chained = readMethodName(cursor);
        if (
          chained &&
          DYNAMIC_DISPATCH.has(chained.name.toLowerCase()) &&
          cursor.peek()?.type === "lparen"
        ) {
          return emitDynamicDispatch(undefined, {
            packageName: currentPackage,
            exemplar: method.name,
            targetPrefix: `var:${method.name}.`,
            unresolved: false,
            variant: "variable",
          });
        }
        if (chained && isCallSite(chained.name)) {
          emitCallEdge(
            scope.symbol.id,
            `var:${method.name}.${chained.name}`,
            chained.line,
            chained.name,
            "variable",
          );
          return true;
        }
      }
      cursor.seek(start);
      return false;
    }

    if (token.type === "keyword" && (token.lower === "_self" || token.lower === "_clone")) {
      cursor.next();
      if (cursor.peek()?.type === "dot" && cursor.peek()!.line === token.line) {
        cursor.next();
        const method = readMethodName(cursor);
        if (method && DYNAMIC_DISPATCH.has(method.name.toLowerCase()) && cursor.peek()?.type === "lparen") {
          cursor.seek(start);
          cursor.next();
          cursor.next();
          const pkg = scope.exemplarPackage ?? currentPackage;
          const exemplar = scope.exemplar ?? scope.symbol.name;
          return emitDynamicDispatch(undefined, {
            packageName: pkg,
            exemplar,
            targetPrefix: `${pkg}:${exemplar}.`,
            unresolved: false,
          });
        }
        if (method && isCallSite(method.name)) {
          const pkg = scope.exemplarPackage ?? currentPackage;
          const exemplar = scope.exemplar ?? "_self";
          emitCallEdge(scope.symbol.id, methodId(pkg, exemplar, method.name), method.line, method.name);
          return true;
        }
        if (method && cursor.peek()?.type === "dot" && cursor.peek()!.line === method.line) {
          cursor.next();
          const chained = readMethodName(cursor);
          if (
            chained &&
            DYNAMIC_DISPATCH.has(chained.name.toLowerCase()) &&
            cursor.peek()?.type === "lparen"
          ) {
            return emitDynamicDispatch(undefined, {
              packageName: currentPackage,
              exemplar: method.name,
              targetPrefix: `var:${method.name}.`,
              unresolved: false,
              variant: "variable",
            });
          }
          if (chained && isCallSite(chained.name)) {
            emitCallEdge(
              scope.symbol.id,
              `var:${method.name}.${chained.name}`,
              chained.line,
              chained.name,
              "variable",
            );
            return true;
          }
        }
      }
      cursor.seek(start);
      return false;
    }

    if (token.type === "keyword" && token.lower === "_super") {
      cursor.next();
      let parentName: string | undefined;
      let parentPackage: string | undefined;
      if (cursor.peek()?.type === "lparen") {
        cursor.next();
        const parent = readQualifiedName(cursor);
        parentName = parent?.name;
        parentPackage = parent?.packageName;
        if (cursor.peek()?.type === "rparen") {
          cursor.next();
        }
      }
      if (cursor.peek()?.type === "dot" && cursor.peek()!.line === (cursor.peek(-1)?.line ?? token.line)) {
        cursor.next();
        const method = readMethodName(cursor);
        if (method && isCallSite(method.name)) {
          const pkg = resolvePackage(
            parentPackage,
            scope.exemplarPackage ?? currentPackage,
          );
          const targetExemplar = parentName ?? scope.exemplar ?? "_super";
          emitCallEdge(scope.symbol.id, methodId(pkg, targetExemplar, method.name), method.line, method.name);
          return true;
        }
      }
      cursor.seek(start);
      return false;
    }

    if (token.type === "identifier") {
      const receiver = readQualifiedName(cursor);
      if (receiver && cursor.peek()?.type === "dot" && cursor.peek()!.line === receiver.line) {
        cursor.next();
        const method = readMethodName(cursor);
        if (method && DYNAMIC_DISPATCH.has(method.name.toLowerCase()) && cursor.peek()?.type === "lparen") {
          const resolved = resolveReceiver(receiver);
          return emitDynamicDispatch(receiver, resolved);
        }
        if (method && isCallSite(method.name) && isCallableReceiver(receiver)) {
          const resolved = resolveReceiver(receiver);
          if (resolved.unresolved) {
            unresolvedReceivers += 1;
          }
          emitCallEdge(
            scope.symbol.id,
            resolved.targetPrefix + method.name,
            method.line,
            method.name,
            resolved.variant,
          );
          return true;
        }
        if (method && cursor.peek()?.type === "dot" && cursor.peek()!.line === method.line) {
          cursor.next();
          const chained = readMethodName(cursor);
          if (
            chained &&
            DYNAMIC_DISPATCH.has(chained.name.toLowerCase()) &&
            cursor.peek()?.type === "lparen"
          ) {
            return emitDynamicDispatch(undefined, {
              packageName: currentPackage,
              exemplar: method.name,
              targetPrefix: `var:${method.name}.`,
              unresolved: false,
              variant: "variable",
            });
          }
          if (chained && isCallSite(chained.name)) {
            emitCallEdge(
              scope.symbol.id,
              `var:${method.name}.${chained.name}`,
              chained.line,
              chained.name,
              "variable",
            );
            return true;
          }
        }
      }
      cursor.seek(start);
    }

    return false;
  }

  function emitCallEdge(
    sourceId: string,
    targetId: string,
    line: number,
    methodName: string,
    variant?: string,
  ): void {
    const assignment = methodName.endsWith("<<");
    emitEdge({
      sourceId,
      targetId,
      kind: "calls",
      line,
      ...(assignment ? { variant: "assignment" } : variant ? { variant } : {}),
    });
    if (!assignment) {
      callCount += 1;
    }
  }

  function emitDynamicDispatch(
    receiver: QualifiedName | undefined,
    resolved: {
      packageName: string;
      exemplar: string;
      targetPrefix: string;
      unresolved: boolean;
      variant?: string;
    },
  ): boolean {
    const packageName = resolved.packageName;
    const exemplar = resolved.exemplar;
    dynamicDispatchCount += 1;
    callCount += 1;
    if (cursor.peek()?.type === "identifier") {
      cursor.next();
    }
    if (cursor.peek()?.type !== "lparen") {
      return true;
    }
    cursor.next();
    const message = cursor.peek();
    const next = cursor.peek(1);
    const literalMessage =
      message?.type === "symbol" &&
      next &&
      (next.type === "comma" || next.type === "rparen");

    if (literalMessage && message) {
      cursor.next();
      emitEdge({
        sourceId: currentScopeId()!,
        targetId: `${resolved.targetPrefix}${message.value}`,
        kind: "calls",
        line: message.line,
        variant: "dynamic",
      });
    } else {
      unresolvedReceivers += 1;
      const line = message?.line ?? cursor.peek(-1)?.line ?? 1;
      const label =
        message?.type === "identifier"
          ? message.value
          : message?.type === "symbol"
            ? `${message.value}+`
            : "computed";
      emitEdge({
        sourceId: currentScopeId()!,
        targetId: `dynamic:${label}`,
        kind: "calls",
        line,
        variant: "dynamic-unresolved",
      });
    }
    if (receiver && resolveReceiver(receiver).unresolved) {
      unresolvedReceivers += 1;
    }
    return true;
  }

  function isCallSite(methodName: string): boolean {
    if (methodName.endsWith("<<")) {
      return true;
    }
    return cursor.peek()?.type === "lparen";
  }

  function isCallableReceiver(receiver: QualifiedName): boolean {
    const lower = receiver.name.toLowerCase();
    if (CALL_SKIP_RECEIVERS.has(lower)) {
      return false;
    }
    return true;
  }

  function resolveReceiver(receiver: QualifiedName): {
    packageName: string;
    exemplar: string;
    targetPrefix: string;
    unresolved: boolean;
    variant?: string;
  } {
    const lower = receiver.name.toLowerCase();
    const scope = currentScope();
    const inferred = scope?.localTypes.get(lower);
    if (inferred) {
      return {
        packageName: inferred.packageName,
        exemplar: inferred.name,
        targetPrefix: `${inferred.packageName}:${inferred.name}.`,
        unresolved: false,
      };
    }
    if (scope?.locals.has(lower)) {
      return {
        packageName: currentPackage,
        exemplar: receiver.name,
        targetPrefix: `var:${receiver.name}.`,
        unresolved: false,
        variant: "variable",
      };
    }
    if (receiver.packageName) {
      return {
        packageName: receiver.packageName,
        exemplar: receiver.name,
        targetPrefix: `${receiver.packageName}:${receiver.name}.`,
        unresolved: false,
      };
    }
    if (knownTypes.has(lower) || knownGlobals.has(lower)) {
      const pkg = knownTypes.get(lower) ?? currentPackage;
      return {
        packageName: pkg,
        exemplar: receiver.name,
        targetPrefix: `${pkg}:${receiver.name}.`,
        unresolved: false,
      };
    }
    if (scope?.exemplar && lower === scope.exemplar.toLowerCase()) {
      const pkg = scope.exemplarPackage ?? currentPackage;
      return {
        packageName: pkg,
        exemplar: scope.exemplar,
        targetPrefix: `${pkg}:${scope.exemplar}.`,
        unresolved: false,
      };
    }
    return {
      packageName: currentPackage,
      exemplar: receiver.name,
      targetPrefix: `${currentPackage}:${receiver.name}.`,
      unresolved: true,
    };
  }
}
