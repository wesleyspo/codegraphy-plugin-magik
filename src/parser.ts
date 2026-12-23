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

const BLOCK_OPENERS = new Set([
  "_block",
  "_proc",
  "_loop",
  "_if",
  "_protect",
  "_handling",
  "_catch",
  "_try",
]);

const BLOCK_CLOSERS = new Set([
  "_endblock",
  "_endproc",
  "_endloop",
  "_endif",
  "_endprotect",
  "_endhandling",
  "_endcatch",
  "_endtry",
]);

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

interface QualifiedName {
  packageName?: string;
  name: string;
  line: number;
  column: number;
}

interface OpenMethod {
  symbol: MagikSymbol;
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
  let currentScopeId: string | undefined;
  let currentExemplar: string | undefined;
  let currentExemplarPackage: string | undefined;
  let methodDepth = 0;
  let locals = new Set<string>();
  let blockDepth = 0;
  let attemptedDefinitions = 0;
  let dynamicDispatchCount = 0;
  let unresolvedReceivers = 0;
  let unclosedBlocks = 0;

  const symbols: MagikSymbol[] = [];
  const dependencies: MagikDependency[] = [];
  const seenEdges = new Set<string>();
  const knownTypes = new Map<string, string>();
  const knownGlobals = new Set<string>();
  const openMethods: OpenMethod[] = [];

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
    const key = `${edge.sourceId}|${edge.kind}|${edge.targetId}|${edge.variant ?? ""}`;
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
      attemptedDefinitions += 1;
      const start = cursor.next()!;
      const nameToken = cursor.peek();
      if (nameToken && (nameToken.type === "identifier" || nameToken.type === "symbol")) {
        cursor.next();
        emitSymbol(
          decorateSymbol({
            id: symbolId(currentPackage, nameToken.value),
            name: nameToken.value,
            packageName: currentPackage,
            kind: "global",
            line: nameToken.line,
            startLine: start.line,
            endLine: nameToken.line,
          }),
        );
      }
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
        parseMethod(modifiers, startLine);
        continue;
      }
      continue;
    }

    if (token.type === "keyword" && token.lower === "_method") {
      parseMethod({ isPrivate: false, isIter: false, isAbstract: false }, token.line);
      continue;
    }

    if (token.type === "keyword" && token.lower === "_endmethod") {
      const end = cursor.next()!;
      if (methodDepth > 0) {
        methodDepth -= 1;
      } else {
        unclosedBlocks += 1;
      }
      const open = openMethods.pop();
      if (open) {
        open.symbol.endLine = end.line;
      }
      if (methodDepth === 0) {
        currentScopeId = undefined;
        currentExemplar = undefined;
        currentExemplarPackage = undefined;
        locals = new Set();
      }
      pendingDocs = [];
      continue;
    }

    if (token.type === "keyword" && BLOCK_OPENERS.has(token.lower)) {
      blockDepth += 1;
      cursor.next();
      continue;
    }

    if (token.type === "keyword" && BLOCK_CLOSERS.has(token.lower)) {
      if (blockDepth > 0) {
        blockDepth -= 1;
      } else {
        unclosedBlocks += 1;
      }
      cursor.next();
      continue;
    }

    if (
      methodDepth > 0 &&
      token.type === "keyword" &&
      LOCAL_DECLARATORS.has(token.lower)
    ) {
      cursor.next();
      while (cursor.peek()?.type === "identifier" || cursor.peek()?.type === "comma") {
        const local = cursor.next()!;
        if (local.type === "identifier") {
          locals.add(local.lower);
        }
      }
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
        parseSharedDefinition(receiver, SHARED_DEFINERS[definer.lower]!, definer.line);
        continue;
      }
      cursor.seek(saved);
    }

    if (methodDepth > 0 && currentScopeId) {
      if (tryEmitCall()) {
        continue;
      }
    }

    pendingDocs = [];
    cursor.next();
  }

  if (methodDepth > 0) {
    unclosedBlocks += methodDepth;
    for (const open of openMethods) {
      open.symbol.endLine = Math.max(open.symbol.endLine, lastConsumedLine(cursor, open.symbol.startLine));
    }
  }
  if (blockDepth > 0) {
    unclosedBlocks += blockDepth;
  }

  const mappedDefinitions = symbols.length;
  const pragmaCount = symbols.filter((symbol) => symbol.pragma).length;
  const confidence = estimateMagikMappingConfidence(
    {
      totalDefinitions: Math.max(attemptedDefinitions, mappedDefinitions),
      mappedDefinitions,
      dynamicDispatchCount,
      unresolvedReceivers,
      unclosedBlocks,
      pragmaCoverage:
        mappedDefinitions === 0 ? 1 : Number((pragmaCount / mappedDefinitions).toFixed(2)),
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

  function parseExemplar(): void {
    attemptedDefinitions += 1;
    const definer = cursor.next()!;
    if (cursor.peek()?.type !== "lparen") {
      return;
    }
    cursor.next();
    const name = readQualifiedName(cursor);
    if (!name) {
      skipUntilMatchingParen(cursor);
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
      return;
    }
    cursor.next();
    const name = readQualifiedName(cursor);
    if (!name) {
      skipUntilMatchingParen(cursor);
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
    emitSymbol(symbol);
    emitEdge({
      sourceId: symbolId(packageName, receiver.name),
      targetId: id,
      kind: "defines_method",
      line: methodKeyword.line,
    });
    knownTypes.set(receiver.name.toLowerCase(), packageName);

    locals = params.locals;
    currentScopeId = id;
    currentExemplar = receiver.name;
    currentExemplarPackage = packageName;
    methodDepth += 1;
    openMethods.push({ symbol });
  }

  function parseSharedDefinition(
    receiver: QualifiedName,
    kind: MagikSymbolKind,
    line: number,
  ): void {
    attemptedDefinitions += 1;
    if (cursor.peek()?.type === "lparen") {
      cursor.next();
    }
    const name = readQualifiedName(cursor);
    if (!name) {
      return;
    }
    const packageName = resolvePackage(receiver.packageName, currentPackage);
    const symbol = decorateSymbol(
      {
        id: `${packageName}:${receiver.name}.${name.name}`,
        name: `${receiver.name}.${name.name}`,
        packageName,
        kind,
        line: name.line || line,
        startLine: receiver.line,
        endLine: name.line || line,
      },
      {
        signature: `${receiver.name}.${kind}(:${name.name})`,
        containerId: symbolId(packageName, receiver.name),
      },
    );
    emitSymbol(symbol);
    knownTypes.set(receiver.name.toLowerCase(), packageName);
  }

  function tryEmitCall(): boolean {
    const start = cursor.position;
    const token = cursor.peek();
    if (!token || !currentScopeId) {
      return false;
    }

    if (
      token.type === "identifier" &&
      (DYNAMIC_DISPATCH.has(token.lower) ||
        token.lower === "!perform" ||
        token.lower.endsWith("!perform")) &&
      cursor.peek(1)?.type === "lparen"
    ) {
      return emitDynamicDispatch(undefined, currentExemplarPackage ?? currentPackage, currentExemplar ?? "_self");
    }

    if (token.type === "keyword" && (token.lower === "_self" || token.lower === "_clone")) {
      cursor.next();
      if (cursor.peek()?.type === "dot") {
        cursor.next();
        const method = readMethodName(cursor);
        if (method && DYNAMIC_DISPATCH.has(method.name.toLowerCase()) && cursor.peek()?.type === "lparen") {
          cursor.seek(start);
          cursor.next();
          cursor.next();
          return emitDynamicDispatch(
            undefined,
            currentExemplarPackage ?? currentPackage,
            currentExemplar ?? "_self",
          );
        }
        if (method && isCallSite(method.name)) {
          const pkg = currentExemplarPackage ?? currentPackage;
          const exemplar = currentExemplar ?? "_self";
          emitEdge({
            sourceId: currentScopeId,
            targetId: methodId(pkg, exemplar, method.name),
            kind: "calls",
            line: method.line,
          });
          return true;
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
      if (cursor.peek()?.type === "dot") {
        cursor.next();
        const method = readMethodName(cursor);
        if (method && isCallSite(method.name)) {
          const pkg = resolvePackage(
            parentPackage,
            currentExemplarPackage ?? currentPackage,
          );
          const targetExemplar = parentName ?? currentExemplar ?? "_super";
          emitEdge({
            sourceId: currentScopeId,
            targetId: methodId(pkg, targetExemplar, method.name),
            kind: "calls",
            line: method.line,
          });
          return true;
        }
      }
      cursor.seek(start);
      return false;
    }

    if (token.type === "identifier") {
      const receiver = readQualifiedName(cursor);
      if (receiver && cursor.peek()?.type === "dot") {
        cursor.next();
        const method = readMethodName(cursor);
        if (method && DYNAMIC_DISPATCH.has(method.name.toLowerCase()) && cursor.peek()?.type === "lparen") {
          const pkg = resolvePackage(
            receiver.packageName,
            knownTypes.get(receiver.name.toLowerCase()) ?? currentPackage,
          );
          return emitDynamicDispatch(receiver, pkg, receiver.name);
        }
        if (method && isCallSite(method.name) && isCallableReceiver(receiver)) {
          const pkg = resolvePackage(
            receiver.packageName,
            knownTypes.get(receiver.name.toLowerCase()) ?? currentPackage,
          );
          if (!isResolvedReceiver(receiver)) {
            unresolvedReceivers += 1;
          }
          emitEdge({
            sourceId: currentScopeId,
            targetId: methodId(pkg, receiver.name, method.name),
            kind: "calls",
            line: method.line,
          });
          return true;
        }
      }
      cursor.seek(start);
    }

    return false;
  }

  function emitDynamicDispatch(
    receiver: QualifiedName | undefined,
    packageName: string,
    exemplar: string,
  ): boolean {
    dynamicDispatchCount += 1;
    cursor.next();
    if (cursor.peek()?.type !== "lparen") {
      return true;
    }
    cursor.next();
    const message = cursor.peek();
    if (message?.type === "symbol") {
      const methodName = message.value;
      cursor.next();
      emitEdge({
        sourceId: currentScopeId!,
        targetId: methodId(packageName, exemplar, methodName),
        kind: "calls",
        line: message.line,
        variant: "dynamic",
      });
    } else {
      unresolvedReceivers += 1;
    }
    if (receiver && !isResolvedReceiver(receiver)) {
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
    if (locals.has(lower) || CALL_SKIP_RECEIVERS.has(lower)) {
      return false;
    }
    return true;
  }

  function isResolvedReceiver(receiver: QualifiedName): boolean {
    const lower = receiver.name.toLowerCase();
    if (receiver.packageName) {
      return true;
    }
    if (knownTypes.has(lower) || knownGlobals.has(lower)) {
      return true;
    }
    return Boolean(currentExemplar && lower === currentExemplar.toLowerCase());
  }

  function skipUntilCurrentCall(): void {
    if (cursor.peek()?.type === "rparen") {
      cursor.next();
      return;
    }
    let depth = 1;
    while (!cursor.eof() && depth > 0) {
      const token = cursor.next()!;
      if (token.type === "lparen") {
        depth += 1;
      } else if (token.type === "rparen") {
        depth -= 1;
      }
    }
  }
}
