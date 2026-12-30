/**
 * Classic `<script>` Top-Level Lexical Scope Bridge
 *
 * In browsers, top-level `const`, `let`, and `class` declarations in classic
 * `<script>` tags live in the shared global lexical environment and remain
 * visible to subsequent classic scripts, timers, and ES modules.
 *
 * In Deno/V8, indirect `(0, eval)(code)` creates a fresh lexical environment
 * per call, so `const Cart = ...` in `<head>` disappears as soon as that
 * `<script>` finishes. This module scans top-level declarations using a
 * lightweight JS lexer (respecting strings, template literals, comments, regex
 * literals, and nesting depth) and appends a safe binding footer that bridges
 * those declarations onto `globalThis` without modifying original line numbers.
 */

export interface TopLevelDeclarations {
  readonly bindings: string[]; // const / class / function (exported by value)
  readonly mutableBindings: string[]; // let / strict-mode var (live getter/setter)
}

const IDENT_START = /[A-Za-z_$]/;
const IDENT_CONT = /[A-Za-z0-9_$]/;

const RESERVED_WORDS = new Set([
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

const PROTECTED_GLOBALS = new Set([
  "globalThis",
  "window",
  "self",
  "top",
  "parent",
  "frames",
  "document",
  "location",
  "undefined",
  "NaN",
  "Infinity",
  "eval",
  "arguments",
]);

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

function isIdentStart(ch: string): boolean {
  return IDENT_START.test(ch) || ch.charCodeAt(0) > 0x7f;
}

function isIdentCont(ch: string): boolean {
  return IDENT_CONT.test(ch) || ch.charCodeAt(0) > 0x7f;
}

function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === "\f" || ch === "\v";
}

function skipWsAndComments(code: string, pos: number): { pos: number; sawNewline: boolean } {
  const len = code.length;
  let i = pos;
  let sawNewline = false;
  while (i < len) {
    const ch = code[i];
    if (isWhitespace(ch)) {
      if (ch === "\n" || ch === "\r") {
        sawNewline = true;
      }
      i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < len && code[i] !== "\n" && code[i] !== "\r") {
        i++;
      }
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) {
        if (code[i] === "\n" || code[i] === "\r") {
          sawNewline = true;
        }
        i++;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    break;
  }
  return { pos: i, sawNewline };
}

function skipString(code: string, pos: number, quote: string): number {
  const len = code.length;
  let i = pos + 1;
  while (i < len) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    if (ch === "\n" || ch === "\r") {
      return i;
    }
    i++;
  }
  return len;
}

function skipRegex(code: string, pos: number): number {
  const len = code.length;
  let i = pos + 1;
  let inClass = false;
  while (i < len) {
    const ch = code[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      inClass = true;
    } else if (ch === "]") {
      inClass = false;
    } else if (ch === "/" && !inClass) {
      i++;
      while (i < len && /[a-z]/i.test(code[i])) {
        i++;
      }
      return i;
    } else if (ch === "\n" || ch === "\r") {
      return i;
    }
    i++;
  }
  return len;
}

function readIdent(code: string, pos: number): { ident: string; next: number } {
  let i = pos;
  while (i < code.length && isIdentCont(code[i])) {
    i++;
  }
  return { ident: code.slice(pos, i), next: i };
}

/**
 * Skip a single expression inside a declarator initializer (`= ...`) or
 * destructuring default value, stopping before a depth-0 delimiter in `stops`.
 */
function skipInitializer(code: string, start: number, stops: Set<string>): number {
  const len = code.length;
  let i = start;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  const tplBraces: number[] = [];
  let canRegex = true;

  while (i < len) {
    const ch = code[i];

    if (brace === 0 && paren === 0 && bracket === 0 && tplBraces.length === 0 && stops.has(ch)) {
      return i;
    }

    if (isWhitespace(ch)) {
      if ((ch === "\n" || ch === "\r") && brace === 0 && paren === 0 && bracket === 0 && tplBraces.length === 0) {
        if (stops.has("\n")) {
          // Only stop on newline if the next non-ws token cannot continue the expression.
          const peek = skipWsAndComments(code, i);
          const nextCh = code[peek.pos] ?? "";
          const nextWord = isIdentStart(nextCh) ? readIdent(code, peek.pos).ident : "";
          if (
            nextCh === "" ||
            nextCh === ";" ||
            nextCh === "}" ||
            (nextWord !== "" && !canRegex && nextWord !== "in" && nextWord !== "instanceof")
          ) {
            return i;
          }
        }
      }
      i++;
      continue;
    }

    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < len && code[i] !== "\n" && code[i] !== "\r") {
        i++;
      }
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) {
        i++;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipString(code, i, ch);
      canRegex = false;
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < len) {
        if (code[i] === "\\") {
          i += 2;
        } else if (code[i] === "`") {
          i++;
          break;
        } else if (code[i] === "$" && code[i + 1] === "{") {
          tplBraces.push(brace);
          brace++;
          i += 2;
          canRegex = true;
          break;
        } else {
          i++;
        }
      }
      if (tplBraces.length === 0 || code[i - 1] === "`") {
        canRegex = false;
      }
      continue;
    }
    if (ch === "/" && canRegex) {
      i = skipRegex(code, i);
      canRegex = false;
      continue;
    }

    if (ch === "{") {
      brace++;
      canRegex = true;
      i++;
      continue;
    }
    if (ch === "}") {
      if (tplBraces.length > 0 && brace - 1 === tplBraces[tplBraces.length - 1]) {
        tplBraces.pop();
        brace--;
        i++;
        // Resume template literal body
        while (i < len) {
          if (code[i] === "\\") {
            i += 2;
          } else if (code[i] === "`") {
            i++;
            canRegex = false;
            break;
          } else if (code[i] === "$" && code[i + 1] === "{") {
            tplBraces.push(brace);
            brace++;
            i += 2;
            canRegex = true;
            break;
          } else {
            i++;
          }
        }
        continue;
      }
      if (brace === 0) {
        return i;
      }
      brace--;
      canRegex = false;
      i++;
      continue;
    }
    if (ch === "(") {
      paren++;
      canRegex = true;
      i++;
      continue;
    }
    if (ch === ")") {
      if (paren === 0) {
        return i;
      }
      paren--;
      canRegex = false;
      i++;
      continue;
    }
    if (ch === "[") {
      bracket++;
      canRegex = true;
      i++;
      continue;
    }
    if (ch === "]") {
      if (bracket === 0) {
        return i;
      }
      bracket--;
      canRegex = false;
      i++;
      continue;
    }

    if (isIdentStart(ch)) {
      const { ident, next } = readIdent(code, i);
      canRegex = REGEX_PRECEDING_KEYWORDS.has(ident);
      i = next;
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(code[i])) {
        i++;
      }
      canRegex = false;
      continue;
    }

    canRegex = true;
    i++;
  }

  return i;
}

/**
 * Parse a binding pattern (identifier, `{ a, b: c = 1, ...r }`, `[x, , y = 2]`)
 * and append bound names to `out`.
 */
function parseBindingPattern(code: string, start: number, out: string[]): number {
  let i = skipWsAndComments(code, start).pos;
  const ch = code[i];
  if (!ch) {
    return i;
  }

  if (ch === "{") {
    i++;
    while (i < code.length) {
      i = skipWsAndComments(code, i).pos;
      if (i >= code.length || code[i] === "}") {
        return Math.min(code.length, i + 1);
      }
      if (code[i] === ",") {
        i++;
        continue;
      }
      if (code.slice(i, i + 3) === "...") {
        i = parseBindingPattern(code, i + 3, out);
        continue;
      }
      // Property key: identifier, string, number, or computed `[expr]`
      let keyIdent: string | null = null;
      if (code[i] === "[") {
        i = skipInitializer(code, i + 1, new Set(["]"]));
        if (code[i] === "]") {
          i++;
        }
      } else if (code[i] === "'" || code[i] === '"') {
        i = skipString(code, i, code[i]);
      } else if (isIdentStart(code[i])) {
        const res = readIdent(code, i);
        keyIdent = res.ident;
        i = res.next;
      } else {
        // Number key or unexpected token
        while (i < code.length && code[i] !== ":" && code[i] !== "," && code[i] !== "}") {
          i++;
        }
      }

      i = skipWsAndComments(code, i).pos;
      if (code[i] === ":") {
        i = parseBindingPattern(code, i + 1, out);
      } else if (keyIdent && !RESERVED_WORDS.has(keyIdent)) {
        out.push(keyIdent);
      }

      i = skipWsAndComments(code, i).pos;
      if (code[i] === "=") {
        i = skipInitializer(code, i + 1, new Set([",", "}"]));
      }
      i = skipWsAndComments(code, i).pos;
      if (code[i] === ",") {
        i++;
      }
    }
    return i;
  }

  if (ch === "[") {
    i++;
    while (i < code.length) {
      i = skipWsAndComments(code, i).pos;
      if (i >= code.length || code[i] === "]") {
        return Math.min(code.length, i + 1);
      }
      if (code[i] === ",") {
        i++;
        continue;
      }
      if (code.slice(i, i + 3) === "...") {
        i = parseBindingPattern(code, i + 3, out);
      } else {
        i = parseBindingPattern(code, i, out);
      }
      i = skipWsAndComments(code, i).pos;
      if (code[i] === "=") {
        i = skipInitializer(code, i + 1, new Set([",", "]"]));
      }
      i = skipWsAndComments(code, i).pos;
      if (code[i] === ",") {
        i++;
      }
    }
    return i;
  }

  if (isIdentStart(ch)) {
    const { ident, next } = readIdent(code, i);
    if (!RESERVED_WORDS.has(ident)) {
      out.push(ident);
    }
    return next;
  }

  return i;
}

function hasTopLevelUseStrict(code: string): boolean {
  let i = skipWsAndComments(code, 0).pos;
  while (i < code.length && (code[i] === "'" || code[i] === '"')) {
    const quote = code[i];
    const end = skipString(code, i, quote);
    const literal = code.slice(i + 1, end - 1);
    if (literal === "use strict") {
      return true;
    }
    i = skipWsAndComments(code, end).pos;
    if (code[i] === ";") {
      i = skipWsAndComments(code, i + 1).pos;
    }
  }
  return false;
}

export function scanTopLevelDeclarations(code: string): TopLevelDeclarations {
  const len = code.length;
  const strictMode = hasTopLevelUseStrict(code);
  const bindings = new Set<string>();
  const mutableBindings = new Set<string>();

  let i = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  const tplBraces: number[] = [];
  let canRegex = true;
  let atStatementStart = true;

  const addBinding = (name: string, mutable: boolean): void => {
    if (!name || RESERVED_WORDS.has(name) || PROTECTED_GLOBALS.has(name)) {
      return;
    }
    if (mutable) {
      bindings.delete(name);
      mutableBindings.add(name);
    } else if (!mutableBindings.has(name)) {
      bindings.add(name);
    }
  };

  while (i < len) {
    const ch = code[i];

    if (isWhitespace(ch)) {
      if ((ch === "\n" || ch === "\r") && brace === 0 && paren === 0 && bracket === 0 && tplBraces.length === 0) {
        if (!canRegex) {
          atStatementStart = true;
        }
      }
      i++;
      continue;
    }

    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < len && code[i] !== "\n" && code[i] !== "\r") {
        i++;
      }
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) {
        i++;
      }
      i = Math.min(len, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipString(code, i, ch);
      canRegex = false;
      atStatementStart = false;
      continue;
    }
    if (ch === "`") {
      i++;
      while (i < len) {
        if (code[i] === "\\") {
          i += 2;
        } else if (code[i] === "`") {
          i++;
          canRegex = false;
          atStatementStart = false;
          break;
        } else if (code[i] === "$" && code[i + 1] === "{") {
          tplBraces.push(brace);
          brace++;
          i += 2;
          canRegex = true;
          atStatementStart = false;
          break;
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === "/" && canRegex) {
      i = skipRegex(code, i);
      canRegex = false;
      atStatementStart = false;
      continue;
    }

    if (ch === "{") {
      brace++;
      canRegex = true;
      atStatementStart = false;
      i++;
      continue;
    }
    if (ch === "}") {
      if (tplBraces.length > 0 && brace - 1 === tplBraces[tplBraces.length - 1]) {
        tplBraces.pop();
        brace--;
        i++;
        while (i < len) {
          if (code[i] === "\\") {
            i += 2;
          } else if (code[i] === "`") {
            i++;
            canRegex = false;
            atStatementStart = false;
            break;
          } else if (code[i] === "$" && code[i + 1] === "{") {
            tplBraces.push(brace);
            brace++;
            i += 2;
            canRegex = true;
            atStatementStart = false;
            break;
          } else {
            i++;
          }
        }
        continue;
      }
      if (brace > 0) {
        brace--;
      }
      canRegex = false;
      atStatementStart = brace === 0 && paren === 0 && bracket === 0 && tplBraces.length === 0;
      i++;
      continue;
    }
    if (ch === "(") {
      paren++;
      canRegex = true;
      atStatementStart = false;
      i++;
      continue;
    }
    if (ch === ")") {
      if (paren > 0) {
        paren--;
      }
      canRegex = false;
      atStatementStart = false;
      i++;
      continue;
    }
    if (ch === "[") {
      bracket++;
      canRegex = true;
      atStatementStart = false;
      i++;
      continue;
    }
    if (ch === "]") {
      if (bracket > 0) {
        bracket--;
      }
      canRegex = false;
      atStatementStart = false;
      i++;
      continue;
    }
    if (ch === ";") {
      canRegex = true;
      atStatementStart = brace === 0 && paren === 0 && bracket === 0 && tplBraces.length === 0;
      i++;
      continue;
    }

    if (isIdentStart(ch)) {
      const { ident, next } = readIdent(code, i);
      const isTopLevel =
        brace === 0 &&
        paren === 0 &&
        bracket === 0 &&
        tplBraces.length === 0 &&
        atStatementStart;

      if (isTopLevel && (ident === "const" || ident === "let" || (strictMode && ident === "var"))) {
        const afterKw = skipWsAndComments(code, next);
        const firstAfter = code[afterKw.pos] ?? "";
        const looksLikeDecl =
          firstAfter === "{" ||
          firstAfter === "[" ||
          (isIdentStart(firstAfter) && !RESERVED_WORDS.has(readIdent(code, afterKw.pos).ident));

        // Guard against `let[0] = 1` vs `let [a] = arr`: for `let [...]`, verify an `=` follows `]`.
        let validLetBracket = true;
        if (ident === "let" && firstAfter === "[") {
          const dummy: string[] = [];
          const afterBracket = parseBindingPattern(code, afterKw.pos, dummy);
          const peekEq = skipWsAndComments(code, afterBracket).pos;
          validLetBracket = code[peekEq] === "=" && code[peekEq + 1] !== "=";
        }

        if (looksLikeDecl && validLetBracket) {
          const isMutable = ident === "let" || ident === "var";
          let cursor = afterKw.pos;
          while (cursor < len) {
            const names: string[] = [];
            cursor = parseBindingPattern(code, cursor, names);
            for (const name of names) {
              addBinding(name, isMutable);
            }
            cursor = skipWsAndComments(code, cursor).pos;
            if (code[cursor] === "=" && code[cursor + 1] !== "=") {
              cursor = skipInitializer(code, cursor + 1, new Set([",", ";", "\n"]));
            }
            cursor = skipWsAndComments(code, cursor).pos;
            if (code[cursor] === ",") {
              cursor = skipWsAndComments(code, cursor + 1).pos;
              continue;
            }
            if (code[cursor] === ";") {
              cursor++;
            }
            break;
          }
          i = cursor;
          canRegex = true;
          atStatementStart = true;
          continue;
        }
      }

      if (isTopLevel && ident === "class") {
        const afterKw = skipWsAndComments(code, next).pos;
        if (afterKw < len && isIdentStart(code[afterKw])) {
          const { ident: className, next: afterName } = readIdent(code, afterKw);
          if (className !== "extends" && !RESERVED_WORDS.has(className)) {
            addBinding(className, false);
            i = afterName;
            canRegex = true;
            atStatementStart = false;
            continue;
          }
        }
      }

      if (isTopLevel && strictMode && ident === "function") {
        let afterKw = skipWsAndComments(code, next).pos;
        if (code[afterKw] === "*") {
          afterKw = skipWsAndComments(code, afterKw + 1).pos;
        }
        if (afterKw < len && isIdentStart(code[afterKw])) {
          const { ident: fnName, next: afterName } = readIdent(code, afterKw);
          if (!RESERVED_WORDS.has(fnName)) {
            addBinding(fnName, false);
            i = afterName;
            canRegex = true;
            atStatementStart = false;
            continue;
          }
        }
      }

      if (isTopLevel && ident === "async") {
        const afterAsync = skipWsAndComments(code, next);
        if (
          !afterAsync.sawNewline &&
          strictMode &&
          code.slice(afterAsync.pos, afterAsync.pos + 8) === "function" &&
          !isIdentCont(code[afterAsync.pos + 8] ?? "")
        ) {
          const afterFn = skipWsAndComments(code, afterAsync.pos + 8).pos;
          if (afterFn < len && isIdentStart(code[afterFn])) {
            const { ident: fnName, next: afterName } = readIdent(code, afterFn);
            if (!RESERVED_WORDS.has(fnName)) {
              addBinding(fnName, false);
              i = afterName;
              canRegex = true;
              atStatementStart = false;
              continue;
            }
          }
        }
      }

      canRegex = REGEX_PRECEDING_KEYWORDS.has(ident);
      atStatementStart = false;
      i = next;
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      while (i < len && /[0-9a-fA-FxXoObBn._]/.test(code[i])) {
        i++;
      }
      canRegex = false;
      atStatementStart = false;
      continue;
    }

    canRegex = true;
    atStatementStart = false;
    i++;
  }

  // If the script ended with unclosed braces/parens/brackets, don't append anything
  // so V8 reports the original syntax error cleanly.
  if (brace !== 0 || paren !== 0 || bracket !== 0 || tplBraces.length !== 0) {
    return { bindings: [], mutableBindings: [] };
  }

  return {
    bindings: Array.from(bindings),
    mutableBindings: Array.from(mutableBindings),
  };
}

export function buildClassicScriptWithGlobalBindings(code: string): string {
  const { bindings, mutableBindings } = scanTopLevelDeclarations(code);
  if (bindings.length === 0 && mutableBindings.length === 0) {
    return code;
  }

  const lines: string[] = [];
  for (const name of bindings) {
    const key = JSON.stringify(name);
    lines.push(
      `try{Object.defineProperty(globalThis,${key},{value:${name},writable:true,configurable:true,enumerable:false});}catch{}`,
    );
  }
  for (const name of mutableBindings) {
    const key = JSON.stringify(name);
    lines.push(
      `try{Object.defineProperty(globalThis,${key},{configurable:true,enumerable:false,get(){return ${name};},set(v){${name}=v;}});}catch{}`,
    );
  }

  // Preserve original line/column numbers by only appending after a newline.
  return `${code}\n;(() => {${lines.join("")}})();`;
}

export function evalClassicScript(code: string): unknown {
  const wrapped = buildClassicScriptWithGlobalBindings(code);
  return (0, eval)(wrapped);
}
