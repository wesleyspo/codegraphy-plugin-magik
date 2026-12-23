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
}

class TokenCursor {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  get length(): number {
    return this.tokens.length;
  }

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
      };
    }
    return { name: nameToken.value, line: nameToken.line };
  }

  return undefined;
}

function skipBalanced(cursor: TokenCursor, open: Token["type"], close: Token["type"]): void {
  const start = cursor.peek();
  if (!start || start.type !== open) {
    return;
  }
  cursor.next();
  let depth = 1;
  while (!cursor.eof() && depth > 0) {
    const token = cursor.next()!;
    if (token.type === open) {
      depth += 1;
    } else if (token.type === close) {
      depth -= 1;
    }
  }
}

function skipUntilMatchingParen(cursor: TokenCursor): void {
  skipBalanced(cursor, "lparen", "rparen");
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

function collectParameterLocals(cursor: TokenCursor): Set<string> {
  const locals = new Set<string>();
  if (cursor.peek()?.type !== "lparen") {
    return locals;
  }
  cursor.next();
  while (!cursor.eof() && cursor.peek()?.type !== "rparen") {
    const token = cursor.peek();
    if (!token) {
      break;
    }
    if (token.type === "identifier") {
      locals.add(token.lower);
    }
    cursor.next();
  }
  if (cursor.peek()?.type === "rparen") {
    cursor.next();
  }
  return locals;
}

function readMethodName(cursor: TokenCursor): { name: string; line: number } | undefined {
  const token = cursor.peek();
  if (!token) {
    return undefined;
  }

  if (token.type === "lbracket") {
    const line = token.line;
    skipBalanced(cursor, "lbracket", "rbracket");
    if (cursor.peek()?.type === "assign") {
      cursor.next();
      return { name: "[]<<", line };
    }
    return { name: "[]", line };
  }

  if (token.type !== "identifier" && token.type !== "symbol") {
    return undefined;
  }

  const nameToken = cursor.next()!;
  let name = nameToken.value;
  if (cursor.peek()?.type === "assign") {
    cursor.next();
    name = `${name}<<`;
  }
  return { name, line: nameToken.line };
}

/**
 * Parse a Magik source file into symbols and structural dependencies.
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
  let currentScopeId: string | undefined;
  let currentExemplar: string | undefined;
  let currentExemplarPackage: string | undefined;
  let methodDepth = 0;
  let locals = new Set<string>();

  const symbols: MagikSymbol[] = [];
  const dependencies: MagikDependency[] = [];
  const seenEdges = new Set<string>();
  const knownTypes = new Map<string, string>();
  const knownGlobals = new Set<string>();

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
    const key = `${edge.sourceId}|${edge.kind}|${edge.targetId}`;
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

  const resolvePackage = (explicit: string | undefined, fallback: string): string =>
    explicit && explicit.length > 0 ? explicit : fallback;

  while (!cursor.eof()) {
    const token = cursor.peek();
    if (!token) {
      break;
    }

    if (token.type === "keyword" && token.lower === "_package") {
      cursor.next();
      const pkg = cursor.peek();
      if (pkg && (pkg.type === "identifier" || pkg.type === "symbol")) {
        currentPackage = pkg.value;
        cursor.next();
      }
      continue;
    }

    if (token.type === "keyword" && token.lower === "_pragma") {
      cursor.next();
      pendingPragma = parsePragma(cursor);
      continue;
    }

    if (token.type === "keyword" && token.lower === "_global") {
      cursor.next();
      const nameToken = cursor.peek();
      if (nameToken && (nameToken.type === "identifier" || nameToken.type === "symbol")) {
        cursor.next();
        emitSymbol({
          id: symbolId(currentPackage, nameToken.value),
          name: nameToken.value,
          packageName: currentPackage,
          kind: "global",
          line: nameToken.line,
        });
      }
      continue;
    }

    if (token.type === "keyword" && METHOD_MODIFIERS.has(token.lower)) {
      const modifiers = { isPrivate: false, isIter: false, isAbstract: false };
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
        parseMethod(modifiers);
        continue;
      }
      continue;
    }

    if (token.type === "keyword" && token.lower === "_method") {
      parseMethod({ isPrivate: false, isIter: false, isAbstract: false });
      continue;
    }

    if (token.type === "keyword" && token.lower === "_endmethod") {
      cursor.next();
      if (methodDepth > 0) {
        methodDepth -= 1;
      }
      if (methodDepth === 0) {
        currentScopeId = undefined;
        currentExemplar = undefined;
        currentExemplarPackage = undefined;
        locals = new Set();
      }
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
      parseExemplar(token.lower === "def_indexed_exemplar" ? "exemplar" : "exemplar");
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

    cursor.next();
  }

  return {
    filePath,
    packageName: currentPackage,
    symbols,
    dependencies,
  };

  function parseExemplar(kind: MagikSymbolKind): void {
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
    emitSymbol({
      id: symbolId(packageName, name.name),
      name: name.name,
      packageName,
      kind,
      line: name.line,
      ...(pragma ? { pragma } : {}),
    });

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

    skipUntilCurrentCall(definer.line);
  }

  function parseMixin(): void {
    cursor.next();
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
    emitSymbol({
      id: symbolId(packageName, name.name),
      name: name.name,
      packageName,
      kind: "mixin",
      line: name.line,
      ...(pragma ? { pragma } : {}),
    });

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
  }

  function parseMethod(modifiers: {
    isPrivate: boolean;
    isIter: boolean;
    isAbstract: boolean;
  }): void {
    const methodKeyword = cursor.next()!;
    const receiver = readQualifiedName(cursor);
    if (!receiver) {
      return;
    }

    let methodName: { name: string; line: number } | undefined;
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
    const symbol: MagikSymbol = {
      id,
      name: `${receiver.name}.${methodName.name}`,
      packageName,
      kind: "method",
      line: methodName.line || methodKeyword.line,
    };
    if (modifiers.isPrivate) {
      symbol.isPrivate = true;
    }
    if (modifiers.isIter) {
      symbol.isIter = true;
    }
    if (modifiers.isAbstract) {
      symbol.isAbstract = true;
    }
    if (pragma) {
      symbol.pragma = pragma;
    }
    emitSymbol(symbol);
    emitEdge({
      sourceId: symbolId(packageName, receiver.name),
      targetId: id,
      kind: "defines_method",
      line: methodKeyword.line,
    });
    knownTypes.set(receiver.name.toLowerCase(), packageName);

    locals = collectParameterLocals(cursor);
    currentScopeId = id;
    currentExemplar = receiver.name;
    currentExemplarPackage = packageName;
    methodDepth += 1;
  }

  function parseSharedDefinition(
    receiver: QualifiedName,
    kind: MagikSymbolKind,
    line: number,
  ): void {
    if (cursor.peek()?.type === "lparen") {
      cursor.next();
    }
    const name = readQualifiedName(cursor);
    if (!name) {
      return;
    }
    const packageName = resolvePackage(receiver.packageName, currentPackage);
    emitSymbol({
      id: `${packageName}:${receiver.name}.${name.name}`,
      name: `${receiver.name}.${name.name}`,
      packageName,
      kind,
      line: name.line || line,
    });
    knownTypes.set(receiver.name.toLowerCase(), packageName);
  }

  function tryEmitCall(): boolean {
    const start = cursor.position;
    const token = cursor.peek();
    if (!token || !currentScopeId) {
      return false;
    }

    if (token.type === "keyword" && (token.lower === "_self" || token.lower === "_clone")) {
      cursor.next();
      if (cursor.peek()?.type === "dot") {
        cursor.next();
        const method = readMethodName(cursor);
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
        if (method && isCallSite(method.name) && isCallableReceiver(receiver)) {
          const pkg = resolvePackage(
            receiver.packageName,
            knownTypes.get(receiver.name.toLowerCase()) ?? currentPackage,
          );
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
    if (receiver.packageName) {
      return true;
    }
    if (knownTypes.has(lower) || knownGlobals.has(lower)) {
      return true;
    }
    if (currentExemplar && lower === currentExemplar.toLowerCase()) {
      return true;
    }
    // Bare receivers that are not locals/parameters are treated as Magik
    // globals or exemplars. This keeps cross-file calls visible without
    // attributing instance-variable traffic to arbitrary locals.
    return true;
  }

  function skipUntilCurrentCall(_line: number): void {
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
