// Code blocks and diffs in body_html.
//
// A presenter writes a code block as
// <pre><code class="language-rust">...</code></pre>; this module
// syntax-highlights it in place with a small built-in tokenizer (no
// library, no network fetch — rikaito serves every asset itself).
// Languages: rust, javascript, typescript, python, json, bash, html,
// css (aliases: rs, js, ts, py, sh, shell, xml). A block whose
// language is unsupported keeps its plain text, and so does a block
// whose code holds live markup instead of pure text.
//
// A diff is written as unified diff text inside
// <pre class="diff">...</pre>; each line is wrapped in a span colored
// by its kind (added / removed / hunk header / file header / meta).
//
// Both transforms only ever partition the block's existing text into
// spans: characters are never added, removed, or reordered, so the
// prose offset space the comment system counts (web/comments.js) is
// identical before and after highlighting — a text comment inside a
// code block or a diff resolves to the same offsets in every state.
// If anything about a block is unexpected, it is left exactly as
// written rather than risk a broken display.
window.rikaitoCode = (() => {
  const KEYWORDS = {
    rust: new Set([
      'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn',
      'else', 'enum', 'extern', 'false', 'fn', 'for', 'if', 'impl', 'in',
      'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub', 'ref', 'return',
      'self', 'static', 'struct', 'super', 'trait', 'true', 'try', 'type',
      'unsafe', 'use', 'where', 'while',
    ]),
    javascript: new Set([
      'async', 'await', 'break', 'case', 'catch', 'class', 'const',
      'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export',
      'extends', 'false', 'finally', 'for', 'from', 'function', 'get',
      'if', 'import', 'in', 'instanceof', 'new', 'null', 'of', 'return',
      'set', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try',
      'typeof', 'undefined', 'var', 'let', 'void', 'while', 'yield',
    ]),
    typescript: new Set([
      'abstract', 'as', 'async', 'await', 'break', 'case', 'catch',
      'class', 'const', 'continue', 'debugger', 'declare', 'default',
      'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
      'finally', 'for', 'from', 'function', 'get', 'if', 'implements',
      'import', 'in', 'infer', 'instanceof', 'interface', 'is', 'keyof',
      'namespace', 'new', 'null', 'of', 'private', 'protected', 'public',
      'readonly', 'return', 'set', 'static', 'super', 'switch', 'this',
      'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'let',
      'void', 'while', 'yield',
    ]),
    python: new Set([
      'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await',
      'break', 'case', 'class', 'continue', 'def', 'del', 'elif', 'else',
      'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
      'is', 'lambda', 'match', 'nonlocal', 'not', 'or', 'pass', 'raise',
      'return', 'try', 'while', 'with', 'yield',
    ]),
    bash: new Set([
      'case', 'coproc', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for',
      'function', 'if', 'in', 'select', 'then', 'time', 'until', 'while',
    ]),
  };

  const TYPES = {
    rust: new Set([
      'Self', 'bool', 'char', 'str', 'i8', 'i16', 'i32', 'i64', 'i128',
      'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'f32', 'f64',
      'String', 'Vec', 'Box', 'Option', 'Result', 'Some', 'None', 'Ok',
      'Err', 'Fn', 'FnMut', 'FnOnce',
    ]),
    typescript: new Set([
      'string', 'number', 'boolean', 'any', 'unknown', 'never', 'void',
      'object', 'symbol', 'bigint',
    ]),
  };

  const ALIASES = {
    rust: 'rust', rs: 'rust',
    javascript: 'javascript', js: 'javascript',
    typescript: 'typescript', ts: 'typescript',
    python: 'python', py: 'python',
    json: 'json',
    bash: 'bash', sh: 'bash', shell: 'bash',
    html: 'html', xml: 'html',
    css: 'css',
  };

  function normalizeLanguage(lang) {
    if (typeof lang !== 'string') return null;
    return ALIASES[lang.trim().toLowerCase()] || null;
  }

  // --- token plumbing -------------------------------------------------
  // Every scanner below walks the source once and emits tokens through
  // push(); adjacent tokens of a kind merge. The scanners' contract is
  // that the token texts concatenate back to the exact source — the
  // tests pin this for every language, because the comment offsets
  // depend on it.

  function makeTokens() {
    const tokens = [];
    return {
      push(type, text) {
        if (!text) return;
        const last = tokens[tokens.length - 1];
        if (last && last.type === type) last.text += text;
        else tokens.push({ type, text });
      },
      list: tokens,
    };
  }

  const isDigit = (c) => !!c && c >= '0' && c <= '9';
  const isIdentStart = (c) =>
    !!c && (/[A-Za-z_$]/.test(c) || c.charCodeAt(0) > 127);
  const isIdentPart = (c) =>
    !!c && (/[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) > 127);

  function scanIdentEnd(src, i) {
    let j = i + 1;
    while (j < src.length && isIdentPart(src[j])) j += 1;
    return j;
  }

  // Numbers across the supported languages: 0x / 0o / 0b forms,
  // underscores, fractions, exponents, and a letter suffix (1u32, 10n,
  // 3j). Deliberately greedy — a misjudged suffix only costs color.
  function scanNumberEnd(src, i) {
    let j = i;
    const prefix = src[j + 1];
    if (
      src[j] === '0' &&
      (prefix === 'x' || prefix === 'X' || prefix === 'o' ||
        prefix === 'O' || prefix === 'b' || prefix === 'B')
    ) {
      j += 2;
      while (j < src.length && /[0-9A-Fa-f_]/.test(src[j])) j += 1;
    } else {
      while (j < src.length && /[0-9_]/.test(src[j])) j += 1;
      if (src[j] === '.' && isDigit(src[j + 1])) {
        j += 1;
        while (j < src.length && /[0-9_]/.test(src[j])) j += 1;
      }
      if (src[j] === 'e' || src[j] === 'E') {
        let k = j + 1;
        if (src[k] === '+' || src[k] === '-') k += 1;
        if (isDigit(src[k])) {
          j = k;
          while (j < src.length && /[0-9_]/.test(src[j])) j += 1;
        }
      }
    }
    while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
    return j;
  }

  // A quoted string starting at src[i]; returns the end index. An
  // unterminated single-line string stops at the line break so one bad
  // line cannot swallow the rest of the block.
  function scanQuotedEnd(src, i, multiline) {
    const quote = src[i];
    let j = i + 1;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === quote) return j + 1;
      if (c === '\n' && !multiline) return j;
      j += 1;
    }
    return src.length;
  }

  function scanTemplateEnd(src, i) {
    let j = i + 1;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '`') return j + 1;
      if (c === '$' && src[j + 1] === '{') {
        j = scanInterpolationEnd(src, j + 2);
        continue;
      }
      j += 1;
    }
    return src.length;
  }

  function scanInterpolationEnd(src, j) {
    let depth = 1;
    while (j < src.length && depth > 0) {
      const c = src[j];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '`') {
        j = scanTemplateEnd(src, j);
        continue;
      } else if (c === '"' || c === "'") {
        j = scanQuotedEnd(src, j, false);
        continue;
      } else if (c === '\\') {
        j += 2;
        continue;
      }
      j += 1;
    }
    return j;
  }

  // A /regex/ literal in JS/TS. Division is told apart by the previous
  // significant token (see scanCLike): a slash after a value is
  // division, anywhere else it opens a regex. Returns the end index
  // and whether a closing slash was found; an unterminated "regex" is
  // reported as not closed so the caller can fall back to division.
  function scanRegexEnd(src, i) {
    let j = i + 1;
    let inClass = false;
    while (j < src.length) {
      const c = src[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '\n') break;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        j += 1;
        while (j < src.length && /[A-Za-z]/.test(src[j])) j += 1;
        return { end: j, closed: true };
      }
      j += 1;
    }
    return { end: j, closed: false };
  }

  const RUST_CHAR = /^'(?:\\(?:u\{[0-9A-Fa-f]+\}|x[0-9A-Fa-f]{2}|.)|[^\\'\n])'/;

  function scanCLike(src, lang) {
    const t = makeTokens();
    const keywords = KEYWORDS[lang];
    const types = TYPES[lang] || new Set();
    // 'value' when the previous significant token can end an operand
    // (identifier, literal, ), ], }) — a slash then means division.
    let prev = 'other';
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        let j = i + 1;
        while (j < src.length && ' \t\n\r'.includes(src[j])) j += 1;
        t.push(null, src.slice(i, j));
        i = j;
        continue;
      }
      if (c === '/' && src[i + 1] === '/') {
        let j = i;
        while (j < src.length && src[j] !== '\n') j += 1;
        t.push('comment', src.slice(i, j));
        i = j;
        prev = 'other';
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        let j;
        if (lang === 'rust') {
          // Rust block comments nest.
          let depth = 1;
          j = i + 2;
          while (j < src.length && depth > 0) {
            if (src[j] === '/' && src[j + 1] === '*') {
              depth += 1;
              j += 2;
            } else if (src[j] === '*' && src[j + 1] === '/') {
              depth -= 1;
              j += 2;
            } else j += 1;
          }
        } else {
          const close = src.indexOf('*/', i + 2);
          j = close < 0 ? src.length : close + 2;
        }
        t.push('comment', src.slice(i, j));
        i = j;
        prev = 'other';
        continue;
      }
      if (lang === 'rust') {
        // Raw and byte strings: r"..", r#".."#, b"..", br#".."#. This
        // is checked before identifiers; it only matches when the
        // prefix is followed directly by a quote, which in Rust is
        // exactly when it is a string prefix.
        const m = /^(?:br|b|r)(#+)?"/.exec(src.slice(i, i + 8));
        if (m) {
          const closer = '"' + (m[1] || '');
          const start = i + m[0].length;
          const close = src.indexOf(closer, start);
          const end = close < 0 ? src.length : close + closer.length;
          t.push('string', src.slice(i, end));
          i = end;
          prev = 'value';
          continue;
        }
        if (c === "'") {
          const cm = RUST_CHAR.exec(src.slice(i, i + 16));
          if (cm) {
            t.push('string', cm[0]);
            i += cm[0].length;
            prev = 'value';
            continue;
          }
          // A lifetime: the quote is punctuation, the name after it is
          // scanned as an ordinary identifier next round.
          t.push(null, c);
          i += 1;
          prev = 'other';
          continue;
        }
      }
      if (c === '"' || c === "'") {
        // Rust string literals may span lines; JS/TS ones may not.
        const end = scanQuotedEnd(src, i, lang === 'rust');
        t.push('string', src.slice(i, end));
        i = end;
        prev = 'value';
        continue;
      }
      if ((lang === 'javascript' || lang === 'typescript') && c === '`') {
        const end = scanTemplateEnd(src, i);
        t.push('string', src.slice(i, end));
        i = end;
        prev = 'value';
        continue;
      }
      if ((lang === 'javascript' || lang === 'typescript') && c === '/' && prev !== 'value') {
        const re = scanRegexEnd(src, i);
        if (re.closed) {
          t.push('string', src.slice(i, re.end));
          i = re.end;
          prev = 'value';
          continue;
        }
      }
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
        const end = scanNumberEnd(src, i);
        t.push('number', src.slice(i, end));
        i = end;
        prev = 'value';
        continue;
      }
      if (isIdentStart(c)) {
        const end = scanIdentEnd(src, i);
        const word = src.slice(i, end);
        let type = null;
        if (keywords.has(word)) type = 'keyword';
        else if (types.has(word)) type = 'type';
        else if (src[end] === '(') type = 'func';
        else if (lang === 'rust' && src[end] === '!' && src[end + 1] !== '=')
          type = 'func';
        else if (lang !== 'javascript' && /^[A-Z]/.test(word)) type = 'type';
        t.push(type, word);
        i = end;
        prev =
          type === 'keyword' && word !== 'this' && word !== 'super'
            ? 'other'
            : 'value';
        continue;
      }
      t.push(null, c);
      prev = c === ')' || c === ']' || c === '}' ? 'value' : 'other';
      i += 1;
    }
    return t.list;
  }

  const PY_STRING_START = /^(?:[rRbBfFuU]{1,2})?(?:'''|"""|'|")/;

  function scanPython(src) {
    const t = makeTokens();
    const keywords = KEYWORDS.python;
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        let j = i + 1;
        while (j < src.length && ' \t\n\r'.includes(src[j])) j += 1;
        t.push(null, src.slice(i, j));
        i = j;
        continue;
      }
      if (c === '#') {
        let j = i;
        while (j < src.length && src[j] !== '\n') j += 1;
        t.push('comment', src.slice(i, j));
        i = j;
        continue;
      }
      const sm = PY_STRING_START.exec(src.slice(i, i + 6));
      if (sm && (c === '"' || c === "'" || 'rRbBfFuU'.includes(c))) {
        const quoteAt = i + sm[0].length - (sm[0].endsWith('"""') || sm[0].endsWith("'''") ? 3 : 1);
        const triple = src.startsWith('"""', quoteAt) || src.startsWith("'''", quoteAt);
        let end;
        if (triple) {
          const closer = src.slice(quoteAt, quoteAt + 3);
          let j = quoteAt + 3;
          end = src.length;
          while (j < src.length) {
            if (src[j] === '\\') {
              j += 2;
              continue;
            }
            if (src.startsWith(closer, j)) {
              end = j + 3;
              break;
            }
            j += 1;
          }
        } else {
          end = scanQuotedEnd(src, quoteAt, false);
        }
        t.push('string', src.slice(i, end));
        i = end;
        continue;
      }
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
        const end = scanNumberEnd(src, i);
        t.push('number', src.slice(i, end));
        i = end;
        continue;
      }
      if (
        c === '@' &&
        /^[ \t]*$/.test(src.slice(src.lastIndexOf('\n', i - 1) + 1, i))
      ) {
        // A decorator at the start of a line: @name or @pkg.name.
        let j = i + 1;
        if (isIdentStart(src[j])) {
          j = scanIdentEnd(src, j);
          while (src[j] === '.' && isIdentStart(src[j + 1])) {
            j = scanIdentEnd(src, j + 1);
          }
          t.push('func', src.slice(i, j));
          i = j;
          continue;
        }
      }
      if (isIdentStart(c)) {
        const end = scanIdentEnd(src, i);
        const word = src.slice(i, end);
        let type = null;
        if (keywords.has(word)) type = 'keyword';
        else if (src[end] === '(') type = 'func';
        else if (/^[A-Z]/.test(word)) type = 'type';
        t.push(type, word);
        i = end;
        continue;
      }
      t.push(null, c);
      i += 1;
    }
    return t.list;
  }

  function scanBash(src) {
    const t = makeTokens();
    const keywords = KEYWORDS.bash;
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        let j = i + 1;
        while (j < src.length && ' \t\n\r'.includes(src[j])) j += 1;
        t.push(null, src.slice(i, j));
        i = j;
        continue;
      }
      if (c === '#' && (i === 0 || /[\s;|&()]/.test(src[i - 1]))) {
        let j = i;
        while (j < src.length && src[j] !== '\n') j += 1;
        t.push('comment', src.slice(i, j));
        i = j;
        continue;
      }
      if (c === '$' && (src[i + 1] === "'" || src[i + 1] === '"')) {
        const end = scanQuotedEnd(src, i + 1, false);
        t.push('string', src.slice(i, end));
        i = end;
        continue;
      }
      if (c === "'") {
        // Single quotes are literal in bash: no escapes inside.
        const close = src.indexOf("'", i + 1);
        const end = close < 0 ? src.length : close + 1;
        t.push('string', src.slice(i, end));
        i = end;
        continue;
      }
      if (c === '"') {
        const end = scanQuotedEnd(src, i, false);
        t.push('string', src.slice(i, end));
        i = end;
        continue;
      }
      if (c === '$') {
        const next = src[i + 1] || '';
        if (next === '{' || next === '(') {
          const open = next;
          const closeCh = next === '{' ? '}' : ')';
          let depth = 1;
          let j = i + 2;
          while (j < src.length && depth > 0) {
            if (src[j] === open) depth += 1;
            else if (src[j] === closeCh) depth -= 1;
            j += 1;
          }
          t.push('var', src.slice(i, j));
          i = j;
          continue;
        }
        if (isIdentStart(next) && next !== '$') {
          const end = scanIdentEnd(src, i + 1);
          t.push('var', src.slice(i, end));
          i = end;
          continue;
        }
        if (/[0-9@*#?$!-]/.test(next)) {
          t.push('var', src.slice(i, i + 2));
          i += 2;
          continue;
        }
        t.push(null, c);
        i += 1;
        continue;
      }
      if (isDigit(c)) {
        const end = scanNumberEnd(src, i);
        t.push('number', src.slice(i, end));
        i = end;
        continue;
      }
      if (isIdentStart(c)) {
        const end = scanIdentEnd(src, i);
        const word = src.slice(i, end);
        let type = null;
        if (keywords.has(word)) type = 'keyword';
        else if (src[end] === '(') type = 'func';
        t.push(type, word);
        i = end;
        continue;
      }
      t.push(null, c);
      i += 1;
    }
    return t.list;
  }

  function scanJson(src) {
    const t = makeTokens();
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        let j = i + 1;
        while (j < src.length && ' \t\n\r'.includes(src[j])) j += 1;
        t.push(null, src.slice(i, j));
        i = j;
        continue;
      }
      if (c === '"') {
        const end = scanQuotedEnd(src, i, false);
        let j = end;
        while (j < src.length && ' \t\n\r'.includes(src[j])) j += 1;
        t.push(src[j] === ':' ? 'attr' : 'string', src.slice(i, end));
        i = end;
        continue;
      }
      if (isDigit(c) || (c === '-' && isDigit(src[i + 1]))) {
        const start = c === '-' ? i + 1 : i;
        const end = scanNumberEnd(src, start);
        t.push('number', src.slice(i, end));
        i = end;
        continue;
      }
      if (isIdentStart(c)) {
        const end = scanIdentEnd(src, i);
        const word = src.slice(i, end);
        t.push(
          word === 'true' || word === 'false' || word === 'null'
            ? 'keyword'
            : null,
          word,
        );
        i = end;
        continue;
      }
      t.push(null, c);
      i += 1;
    }
    return t.list;
  }

  function scanHtml(src) {
    const t = makeTokens();
    let i = 0;
    let inTag = false;
    while (i < src.length) {
      if (!inTag && src.startsWith('<!--', i)) {
        const close = src.indexOf('-->', i + 4);
        const end = close < 0 ? src.length : close + 3;
        t.push('comment', src.slice(i, end));
        i = end;
        continue;
      }
      if (!inTag && src[i] === '<' && src[i + 1] === '!') {
        const close = src.indexOf('>', i + 2);
        const end = close < 0 ? src.length : close + 1;
        t.push('keyword', src.slice(i, end));
        i = end;
        continue;
      }
      if (!inTag && src[i] === '<' && /[A-Za-z/]/.test(src[i + 1] || '')) {
        let j = i + 1;
        t.push(null, '<');
        if (src[j] === '/') {
          t.push(null, '/');
          j += 1;
        }
        if (isIdentStart(src[j])) {
          let k = j + 1;
          while (k < src.length && /[A-Za-z0-9-]/.test(src[k])) k += 1;
          t.push('type', src.slice(j, k));
          j = k;
        }
        inTag = true;
        i = j;
        continue;
      }
      if (inTag) {
        const c = src[i];
        if (c === '>') {
          t.push(null, '>');
          i += 1;
          inTag = false;
          continue;
        }
        if (c === '"' || c === "'") {
          const end = scanQuotedEnd(src, i, true);
          t.push('string', src.slice(i, end));
          i = end;
          continue;
        }
        if (/[^\s=>/]/.test(c)) {
          let j = i;
          while (j < src.length && /[^\s=>/]/.test(src[j])) j += 1;
          const word = src.slice(i, j);
          // An attribute name is followed by '=' or the tag's end; a
          // stray word is still shown as an attribute (best effort).
          t.push('attr', word);
          i = j;
          continue;
        }
        t.push(null, c);
        i += 1;
        continue;
      }
      // Text between tags, up to the next tag-like '<'.
      let j = i;
      while (j < src.length) {
        if (
          src[j] === '<' &&
          (src.startsWith('<!--', j) ||
            src[j + 1] === '!' ||
            /[A-Za-z/]/.test(src[j + 1] || ''))
        ) {
          break;
        }
        j += 1;
      }
      t.push(null, src.slice(i, j));
      i = j;
    }
    return t.list;
  }

  function scanCss(src) {
    const t = makeTokens();
    // Mode stack: 'sel' while reading a selector / at-rule prelude,
    // 'decl' inside a declaration block. An at-rule block holds more
    // selectors; a style-rule block holds declarations.
    const stack = ['sel'];
    let atPrelude = false;
    let inValue = false;
    let i = 0;
    const mode = () => stack[stack.length - 1];
    while (i < src.length) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '*') {
        const close = src.indexOf('*/', i + 2);
        const end = close < 0 ? src.length : close + 2;
        t.push('comment', src.slice(i, end));
        i = end;
        continue;
      }
      if (c === '"' || c === "'") {
        const end = scanQuotedEnd(src, i, false);
        t.push('string', src.slice(i, end));
        i = end;
        continue;
      }
      if (c === '{') {
        t.push(null, c);
        stack.push(atPrelude ? 'sel' : 'decl');
        atPrelude = false;
        inValue = false;
        i += 1;
        continue;
      }
      if (c === '}') {
        t.push(null, c);
        if (stack.length > 1) stack.pop();
        inValue = false;
        i += 1;
        continue;
      }
      if (c === ';') {
        t.push(null, c);
        inValue = false;
        i += 1;
        continue;
      }
      if (c === '@' && isIdentStart(src[i + 1])) {
        const end = scanIdentEnd(src, i + 1);
        t.push('keyword', src.slice(i, end));
        if (mode() === 'sel') atPrelude = true;
        i = end;
        continue;
      }
      if (c === '#' && /[0-9A-Fa-f]/.test(src[i + 1] || '') && mode() === 'decl') {
        let j = i + 1;
        while (j < src.length && /[0-9A-Fa-f]/.test(src[j])) j += 1;
        t.push('number', src.slice(i, j));
        i = j;
        continue;
      }
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
        const end = scanNumberEnd(src, i);
        t.push('number', src.slice(i, end));
        i = end;
        continue;
      }
      if (isIdentStart(c) || (c === '-' && isIdentStart(src[i + 1]))) {
        const start = c === '-' ? i + 1 : i;
        const end = scanIdentEnd(src, start);
        const word = src.slice(i, end);
        let type = null;
        if (mode() === 'sel') type = 'type';
        else if (!inValue) {
          // A property name: the next non-space character is ':'.
          let j = end;
          while (src[j] === ' ' || src[j] === '\t') j += 1;
          if (src[j] === ':') type = 'attr';
        }
        t.push(type, word);
        i = end;
        continue;
      }
      if (c === ':' && mode() === 'decl' && !inValue) {
        t.push(null, c);
        inValue = true;
        i += 1;
        continue;
      }
      if ((c === '.' || c === '#') && mode() === 'sel' && isIdentStart(src[i + 1])) {
        const end = scanIdentEnd(src, i + 1);
        t.push('type', src.slice(i, end));
        i = end;
        continue;
      }
      t.push(null, c);
      i += 1;
    }
    return t.list;
  }

  function tokenize(source, lang) {
    const canonical = normalizeLanguage(lang);
    if (!canonical) return null;
    const src = String(source);
    switch (canonical) {
      case 'rust':
      case 'javascript':
      case 'typescript':
        return scanCLike(src, canonical);
      case 'python':
        return scanPython(src);
      case 'bash':
        return scanBash(src);
      case 'json':
        return scanJson(src);
      case 'html':
        return scanHtml(src);
      case 'css':
        return scanCss(src);
      default:
        return null;
    }
  }

  // --- diffs ----------------------------------------------------------

  function classifyDiffLine(text) {
    if (text.startsWith('diff ')) return 'file';
    if (text.startsWith('--- ') || text.startsWith('+++ ')) return 'file';
    if (text === '---' || text === '+++') return 'file';
    if (text.startsWith('@@')) return 'hunk';
    if (text.startsWith('+')) return 'add';
    if (text.startsWith('-')) return 'del';
    if (text.startsWith('\\') || text.startsWith('index ')) return 'meta';
    return 'context';
  }

  // Splits into lines, keeping each line's terminator separate so the
  // caller can rebuild the exact source text around the line spans.
  function splitLines(source) {
    const lines = [];
    let start = 0;
    for (let i = 0; i < source.length; i += 1) {
      if (source[i] === '\n') {
        lines.push({ text: source.slice(start, i), eol: '\n' });
        start = i + 1;
      }
    }
    if (start < source.length) {
      lines.push({ text: source.slice(start), eol: '' });
    }
    return lines;
  }

  // --- DOM rendering ----------------------------------------------------

  // The block's text as the presenter wrote it: text nodes verbatim,
  // a <br> back into a line break, any other inline markup flattened
  // to its text. (Same helper as web/charts.js and web/mermaid.js.)
  function extractSource(node) {
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) {
        out += n.nodeValue || '';
        return;
      }
      if (n.nodeType !== 1) return;
      if ((n.tagName || '').toLowerCase() === 'br') {
        out += '\n';
        return;
      }
      for (const child of Array.from(n.childNodes || [])) walk(child);
    };
    for (const child of Array.from(node.childNodes || [])) walk(child);
    return out;
  }

  function hasElementChild(node) {
    return Array.from(node.childNodes || []).some((n) => n.nodeType === 1);
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function languageOf(code) {
    const cls =
      typeof code.getAttribute === 'function'
        ? code.getAttribute('class') || ''
        : '';
    for (const name of String(cls).split(/\s+/)) {
      const m = /^language-(\S+)$/.exec(name);
      if (m) return normalizeLanguage(m[1]);
    }
    return null;
  }

  function highlightBlock(code) {
    if (hasElementChild(code)) {
      if (code.dataset) code.dataset.codeState = 'skip';
      return false;
    }
    const lang = languageOf(code);
    if (!lang) {
      if (code.dataset) code.dataset.codeState = 'unsupported';
      return false;
    }
    let tokens;
    try {
      tokens = tokenize(extractSource(code), lang);
    } catch (_) {
      tokens = null;
    }
    if (!tokens) {
      if (code.dataset) code.dataset.codeState = 'error';
      return false;
    }
    clearChildren(code);
    for (const token of tokens) {
      if (token.type) {
        const span = document.createElement('span');
        span.className = 'tok-' + token.type;
        span.textContent = token.text;
        code.appendChild(span);
      } else {
        code.appendChild(document.createTextNode(token.text));
      }
    }
    if (code.dataset) code.dataset.codeState = 'done';
    return true;
  }

  function renderDiffBlock(pre) {
    if (hasElementChild(pre)) {
      if (pre.dataset) pre.dataset.diffState = 'skip';
      return false;
    }
    const lines = splitLines(extractSource(pre));
    clearChildren(pre);
    for (const line of lines) {
      const span = document.createElement('span');
      span.className = 'diff-line diff-' + classifyDiffLine(line.text);
      span.textContent = line.text;
      pre.appendChild(span);
      if (line.eol) pre.appendChild(document.createTextNode(line.eol));
    }
    if (pre.dataset) pre.dataset.diffState = 'done';
    return true;
  }

  // Highlights every not-yet-processed code block and colors every
  // not-yet-processed diff block under root. A code block inside a
  // chart / Mermaid / diff block is not a code block (those blocks
  // hold their own source formats), so it is left alone.
  function renderNew(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return 0;
    let rendered = 0;
    const codes = Array.from(root.querySelectorAll('pre code')).filter(
      (code) => !(code.dataset && code.dataset.codeState),
    );
    for (const code of codes) {
      const pre = code.parentNode;
      if (!pre || (pre.tagName || '').toLowerCase() !== 'pre') continue;
      if (
        pre.classList &&
        (pre.classList.contains('chart') ||
          pre.classList.contains('mermaid') ||
          pre.classList.contains('diff'))
      ) {
        continue;
      }
      if (highlightBlock(code)) rendered += 1;
    }
    const diffs = Array.from(root.querySelectorAll('pre.diff')).filter(
      (pre) => !(pre.dataset && pre.dataset.diffState),
    );
    for (const pre of diffs) {
      if (renderDiffBlock(pre)) rendered += 1;
    }
    return rendered;
  }

  function boot() {
    const body = document.getElementById('body-content');
    if (!body) return;
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      const run = () => {
        scheduled = false;
        renderNew(body);
      };
      if (typeof queueMicrotask === 'function') queueMicrotask(run);
      else setTimeout(run, 0);
    };
    if (typeof MutationObserver === 'function') {
      new MutationObserver(schedule).observe(body, {
        childList: true,
        subtree: true,
      });
    }
    renderNew(body);
  }

  if (typeof document !== 'undefined' && document.getElementById) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
  }

  return {
    normalizeLanguage,
    languageOf,
    tokenize,
    classifyDiffLine,
    splitLines,
    extractSource,
    renderNew,
  };
})();
