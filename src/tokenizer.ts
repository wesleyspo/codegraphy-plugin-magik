import type { Token, TokenType } from "./types.js";

function isIdentStartCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isIdentPartCode(code: number): boolean {
  return (
    isIdentStartCode(code) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 63 ||
    code === 33
  );
}

function isKeywordPartCode(code: number): boolean {
  return isIdentStartCode(code) || (code >= 48 && code <= 57) || code === 95;
}

function push(
  tokens: Token[],
  type: TokenType,
  value: string,
  line: number,
  column: number,
): void {
  tokens.push({
    type,
    value,
    lower: value.toLowerCase(),
    line,
    column,
  });
}

/**
 * Tokenize Magik source in a single O(n) pass.
 *
 * `#` comments and string literals are discarded. `##` documentation comments
 * are preserved as `doccomment` tokens so the parser can attach them to the
 * next exemplar, mixin, or method. Character literals are skipped so quotes
 * and hashes inside them cannot start a string or comment.
 */
export function tokenizeMagik(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let i = 0;
  let line = 1;
  let column = 1;
  let lastSignificant = 0;

  const advance = (count = 1): void => {
    i += count;
    column += count;
  };

  while (i < length) {
    const code = source.charCodeAt(i);

    if (code === 10) {
      line += 1;
      column = 1;
      i += 1;
      continue;
    }

    if (code === 32 || code === 9 || code === 13 || code === 12 || code === 11) {
      advance();
      continue;
    }

    if (code === 35) {
      const startColumn = column;
      if (source.charCodeAt(i + 1) === 35) {
        advance(2);
        while (i < length && source.charCodeAt(i) === 35) {
          advance();
        }
        if (source.charCodeAt(i) === 32) {
          advance();
        }
        const start = i;
        while (i < length && source.charCodeAt(i) !== 10) {
          advance();
        }
        const text = source.slice(start, i).trimEnd();
        push(tokens, "doccomment", text, line, startColumn);
        lastSignificant = 35;
        continue;
      }

      while (i < length && source.charCodeAt(i) !== 10) {
        advance();
      }
      continue;
    }

    if (code === 34 || code === 39) {
      const quote = code;
      advance();
      while (i < length) {
        const current = source.charCodeAt(i);
        if (current === 10) {
          line += 1;
          column = 1;
          i += 1;
          continue;
        }
        if (current === quote) {
          if (source.charCodeAt(i + 1) === quote) {
            advance(2);
            continue;
          }
          advance();
          break;
        }
        advance();
      }
      push(tokens, "literal", "string", line, column);
      lastSignificant = quote;
      continue;
    }

    if (code === 37) {
      const startColumn = column;
      const startLine = line;
      advance();
      if (i >= length) {
        break;
      }
      if (source.charCodeAt(i) === 10) {
        continue;
      }
      if (isIdentStartCode(source.charCodeAt(i))) {
        advance();
        while (i < length && isKeywordPartCode(source.charCodeAt(i))) {
          advance();
        }
      } else {
        advance();
      }
      push(tokens, "literal", "char", startLine, startColumn);
      lastSignificant = 37;
      continue;
    }

    if (code >= 48 && code <= 57) {
      const start = i;
      const startColumn = column;
      advance();
      while (i < length) {
        const current = source.charCodeAt(i);
        if (
          (current >= 48 && current <= 57) ||
          (current === 46 &&
            source.charCodeAt(i + 1) >= 48 &&
            source.charCodeAt(i + 1) <= 57)
        ) {
          advance();
          continue;
        }
        break;
      }
      push(tokens, "literal", source.slice(start, i), line, startColumn);
      lastSignificant = 48;
      continue;
    }

    if (code === 33) {
      const start = i;
      const startColumn = column;
      advance();
      if (i < length && (isIdentStartCode(source.charCodeAt(i)) || source.charCodeAt(i) === 95)) {
        while (
          i < length &&
          (isIdentPartCode(source.charCodeAt(i)) || source.charCodeAt(i) === 33)
        ) {
          advance();
        }
        const value = source.slice(start, i);
        push(tokens, "identifier", value, line, startColumn);
        lastSignificant = 33;
        continue;
      }
      push(tokens, "other", "!", line, startColumn);
      lastSignificant = 33;
      continue;
    }

    if (code === 95) {
      const start = i;
      const startColumn = column;
      advance();
      while (i < length && isKeywordPartCode(source.charCodeAt(i))) {
        advance();
      }
      const value = source.slice(start, i);
      push(tokens, value.length > 1 ? "keyword" : "other", value, line, startColumn);
      lastSignificant = 95;
      continue;
    }

    if (code === 58) {
      const startColumn = column;
      if (source.charCodeAt(i + 1) === 124) {
        const startLine = line;
        advance(2);
        const valueStart = i;
        while (i < length && source.charCodeAt(i) !== 124) {
          if (source.charCodeAt(i) === 10) {
            line += 1;
            column = 1;
            i += 1;
            continue;
          }
          advance();
        }
        const value = source.slice(valueStart, i);
        if (i < length && source.charCodeAt(i) === 124) {
          advance();
        }
        push(tokens, "symbol", value, startLine, startColumn);
        lastSignificant = 124;
        continue;
      }

      const packageContext =
        isIdentPartCode(lastSignificant) || lastSignificant === 33;
      if (!packageContext && i + 1 < length && isIdentStartCode(source.charCodeAt(i + 1))) {
        advance();
        const start = i;
        while (i < length && isIdentPartCode(source.charCodeAt(i))) {
          advance();
        }
        push(tokens, "symbol", source.slice(start, i), line, startColumn);
        lastSignificant = source.charCodeAt(i - 1);
        continue;
      }

      push(tokens, "colon", ":", line, startColumn);
      advance();
      lastSignificant = 58;
      continue;
    }

    if (isIdentStartCode(code)) {
      const start = i;
      const startColumn = column;
      advance();
      while (i < length && isIdentPartCode(source.charCodeAt(i))) {
        advance();
      }
      push(tokens, "identifier", source.slice(start, i), line, startColumn);
      lastSignificant = source.charCodeAt(i - 1);
      continue;
    }

    if (code === 94 && source.charCodeAt(i + 1) === 60 && source.charCodeAt(i + 2) === 60) {
      push(tokens, "assign", "^<<", line, column);
      advance(3);
      lastSignificant = 60;
      continue;
    }

    if (code === 60 && source.charCodeAt(i + 1) === 60) {
      push(tokens, "assign", "<<", line, column);
      advance(2);
      lastSignificant = 60;
      continue;
    }

    if (
      (code === 43 || code === 45 || code === 42 || code === 47) &&
      source.charCodeAt(i + 1) === 60 &&
      source.charCodeAt(i + 2) === 60
    ) {
      push(tokens, "assign", `${source[i]}<<`, line, column);
      advance(3);
      lastSignificant = 60;
      continue;
    }

    const startColumn = column;
    switch (code) {
      case 46:
        push(tokens, "dot", ".", line, startColumn);
        break;
      case 40:
        push(tokens, "lparen", "(", line, startColumn);
        break;
      case 41:
        push(tokens, "rparen", ")", line, startColumn);
        break;
      case 123:
        push(tokens, "lbrace", "{", line, startColumn);
        break;
      case 125:
        push(tokens, "rbrace", "}", line, startColumn);
        break;
      case 91:
        push(tokens, "lbracket", "[", line, startColumn);
        break;
      case 93:
        push(tokens, "rbracket", "]", line, startColumn);
        break;
      case 44:
        push(tokens, "comma", ",", line, startColumn);
        break;
      default:
        push(tokens, "other", source[i]!, line, startColumn);
        break;
    }
    lastSignificant = code;
    advance();
  }

  return tokens;
}
