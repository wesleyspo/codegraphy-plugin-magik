import type { Token, TokenType } from "./types.js";

const IDENT_START = /[A-Za-z]/;
const IDENT_PART = /[A-Za-z0-9_?!]/;
const KEYWORD_PART = /[A-Za-z0-9_]/;

function isIdentStart(ch: string): boolean {
  return IDENT_START.test(ch);
}

function isIdentPart(ch: string): boolean {
  return IDENT_PART.test(ch);
}

function isKeywordPart(ch: string): boolean {
  return KEYWORD_PART.test(ch);
}

function push(
  tokens: Token[],
  type: TokenType,
  value: string,
  line: number,
): void {
  tokens.push({
    type,
    value,
    lower: value.toLowerCase(),
    line,
  });
}

function previousSignificantChar(source: string, index: number): string | undefined {
  for (let i = index - 1; i >= 0; i -= 1) {
    const ch = source[i];
    if (ch !== " " && ch !== "\t" && ch !== "\r" && ch !== "\f" && ch !== "\v") {
      return ch;
    }
  }
  return undefined;
}

function isPackageQualifierContext(source: string, colonIndex: number): boolean {
  const prev = previousSignificantChar(source, colonIndex);
  if (!prev) {
    return false;
  }
  return isIdentPart(prev) || prev === "!";
}

/**
 * Tokenize Magik source.
 *
 * Comments (`#` / `##`) and string literals are discarded while preserving
 * original line numbers. Character literals (`%c`, `%newline`) are skipped so
 * quotes and hashes inside them cannot start a string or comment.
 */
export function tokenizeMagik(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let i = 0;
  let line = 1;

  while (i < length) {
    const ch = source[i]!;

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      i += 1;
      continue;
    }

    if (ch === "#") {
      while (i < length && source[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < length) {
        const current = source[i]!;
        if (current === "\n") {
          line += 1;
          i += 1;
          continue;
        }
        if (current === quote) {
          if (source[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    if (ch === "%") {
      i += 1;
      if (i >= length) {
        break;
      }
      if (source[i] === "\n") {
        continue;
      }
      if (isIdentStart(source[i]!)) {
        i += 1;
        while (i < length && isKeywordPart(source[i]!)) {
          i += 1;
        }
      } else {
        i += 1;
      }
      continue;
    }

    if (ch === "!" ) {
      const start = i;
      i += 1;
      if (i < length && (isIdentStart(source[i]!) || source[i] === "_")) {
        while (i < length && (isIdentPart(source[i]!) || source[i] === "!")) {
          i += 1;
        }
        const value = source.slice(start, i);
        push(tokens, "identifier", value, line);
        continue;
      }
      push(tokens, "other", "!", line);
      continue;
    }

    if (ch === "_") {
      const start = i;
      i += 1;
      while (i < length && isKeywordPart(source[i]!)) {
        i += 1;
      }
      const value = source.slice(start, i);
      push(tokens, value.length > 1 ? "keyword" : "other", value, line);
      continue;
    }

    if (ch === ":") {
      if (source[i + 1] === "|") {
        const startLine = line;
        i += 2;
        let value = "";
        while (i < length && source[i] !== "|") {
          if (source[i] === "\n") {
            line += 1;
          }
          value += source[i];
          i += 1;
        }
        if (i < length && source[i] === "|") {
          i += 1;
        }
        push(tokens, "symbol", value, startLine);
        continue;
      }

      if (!isPackageQualifierContext(source, i) && i + 1 < length && isIdentStart(source[i + 1]!)) {
        i += 1;
        const start = i;
        while (i < length && isIdentPart(source[i]!)) {
          i += 1;
        }
        push(tokens, "symbol", source.slice(start, i), line);
        continue;
      }

      push(tokens, "colon", ":", line);
      i += 1;
      continue;
    }

    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < length && isIdentPart(source[i]!)) {
        i += 1;
      }
      push(tokens, "identifier", source.slice(start, i), line);
      continue;
    }

    if (ch === "^" && source[i + 1] === "<" && source[i + 2] === "<") {
      push(tokens, "assign", "^<<", line);
      i += 3;
      continue;
    }

    if (ch === "<" && source[i + 1] === "<") {
      push(tokens, "assign", "<<", line);
      i += 2;
      continue;
    }

    if (
      (ch === "+" || ch === "-" || ch === "*" || ch === "/") &&
      source[i + 1] === "<" &&
      source[i + 2] === "<"
    ) {
      push(tokens, "assign", `${ch}<<`, line);
      i += 3;
      continue;
    }

    switch (ch) {
      case ".":
        push(tokens, "dot", ".", line);
        break;
      case "(":
        push(tokens, "lparen", "(", line);
        break;
      case ")":
        push(tokens, "rparen", ")", line);
        break;
      case "{":
        push(tokens, "lbrace", "{", line);
        break;
      case "}":
        push(tokens, "rbrace", "}", line);
        break;
      case "[":
        push(tokens, "lbracket", "[", line);
        break;
      case "]":
        push(tokens, "rbracket", "]", line);
        break;
      case ",":
        push(tokens, "comma", ",", line);
        break;
      default:
        push(tokens, "other", ch, line);
        break;
    }
    i += 1;
  }

  return tokens;
}
