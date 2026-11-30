/* Maths notation for Kxko Brief.
   Text between dollar signs is maths, for example  $x^2 + sqrt(x+1)$.  Everything else stays plain text.

   Inside the dollar signs:
     x^2  x^(n+1)  x^-1      powers (a single digit, number or letter, or a bracketed group)
     a_1  a_(n+1)            subscripts
     sqrt(expr)              square root
     root(n, expr)           n-th root, for example root(3, 8)
     frac(top, bottom)       fraction
     *  <=  >=  !=  +-  ->  pi   become · ≤ ≥ ≠ ± → π
   A backslash before a dollar sign (\$) writes a plain dollar sign.

   The same notation is read by the Android app, and the test generator is told to write it. */
(() => {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isLetter = (c) => /[A-Za-z]/.test(c || '');

  // Index of the ")" that closes the "(" at position `open`, or -1 when it never closes.
  function matchParen(s, open) {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') { depth--; if (depth === 0) return i; }
    }
    return -1;
  }

  // Splits "a, b" at commas that are not inside brackets.
  function splitTop(s) {
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      else if (s[i] === ',' && depth === 0) { parts.push(s.slice(start, i)); start = i + 1; }
    }
    parts.push(s.slice(start));
    return parts.map((p) => p.trim());
  }

  // Turns one maths expression (no dollar signs) into HTML.
  function parse(s) {
    let out = '';
    let i = 0;
    while (i < s.length) {
      const unicodeRoot = s[i] === '√' && s[i + 1] === '(';
      const fn = /^(sqrt|root|frac)\(/.exec(s.slice(i));
      if ((fn || unicodeRoot) && !isLetter(s[i - 1])) {
        const open = unicodeRoot ? i + 1 : i + fn[0].length - 1;
        const close = matchParen(s, open);
        if (close !== -1) {
          const inner = s.slice(open + 1, close);
          const parts = splitTop(inner);
          let html = '';
          if (unicodeRoot || fn[1] === 'sqrt') {
            html = `<span class="m-root"><span class="m-rad">√</span><span class="m-body">${parse(inner)}</span></span>`;
          } else if (fn[1] === 'frac' && parts.length === 2) {
            html = `<span class="m-frac"><span class="m-num">${parse(parts[0])}</span><span class="m-den">${parse(parts[1])}</span></span>`;
          } else if (fn[1] === 'root' && parts.length === 2) {
            html = `<span class="m-root"><sup class="m-idx">${parse(parts[0])}</sup><span class="m-rad">√</span><span class="m-body">${parse(parts[1])}</span></span>`;
          }
          if (html) { out += html; i = close + 1; continue; }
        }
      }

      const ch = s[i];
      if (ch === '²' || ch === '³') { out += `<sup class="m-sc">${ch === '²' ? '2' : '3'}</sup>`; i++; continue; }
      if (ch === '^' || ch === '_') {
        let arg = '', next = i + 1;
        if (s[next] === '(') {
          const close = matchParen(s, next);
          if (close !== -1) { arg = s.slice(next + 1, close); next = close + 1; }
        } else {
          const tok = /^-?(?:\d+(?:\.\d+)?|[A-Za-z])/.exec(s.slice(next));
          if (tok) { arg = tok[0]; next += tok[0].length; }
        }
        if (arg) {
          const tag = ch === '^' ? 'sup' : 'sub';
          out += `<${tag} class="m-sc">${parse(arg)}</${tag}>`;
          i = next;
          continue;
        }
      }

      const two = s.slice(i, i + 2);
      if (two === '<=') { out += '≤'; i += 2; continue; }
      if (two === '>=') { out += '≥'; i += 2; continue; }
      if (two === '!=') { out += '≠'; i += 2; continue; }
      if (two === '+-') { out += '±'; i += 2; continue; }
      if (two === '->') { out += '→'; i += 2; continue; }
      if (ch === '*') { out += '·'; i++; continue; }
      if (ch === '-') { out += '−'; i++; continue; }
      if (two.toLowerCase() === 'pi' && !isLetter(s[i - 1]) && !isLetter(s[i + 2])) { out += 'π'; i += 2; continue; }
      out += esc(ch);
      i++;
    }
    return out;
  }

  /** Safe HTML for a text that may contain $...$ maths. Plain text is escaped. */
  function html(text) {
    const s = String(text ?? '');
    let out = '', buf = '', i = 0;
    while (i < s.length) {
      if (s[i] === '\\' && s[i + 1] === '$') { buf += '$'; i += 2; continue; }
      if (s[i] === '$') {
        const end = s.indexOf('$', i + 1);
        if (end > i + 1) {
          out += esc(buf) + `<span class="m">${parse(s.slice(i + 1, end))}</span>`;
          buf = '';
          i = end + 1;
          continue;
        }
      }
      buf += s[i];
      i++;
    }
    return out + esc(buf);
  }

  const looksLikeMaths = (s) => /[\^_²³√]|sqrt\(|root\(|frac\(|<=|>=|!=|\+-/.test(s);

  /** A stored answer is often written plainly (x^2, 2*x). Show it as maths when it looks like maths. */
  function answerHtml(text) {
    const s = String(text ?? '');
    if (s.includes('$')) return html(s);
    return looksLikeMaths(s) ? html(`$${s}$`) : esc(s);
  }

  // ---------- answer checking ----------
  const normalize = (s) => String(s ?? '').toLowerCase()
    .replace(/[−–—]/g, '-')
    .replace(/[·×]/g, '*')
    .replace(/²/g, '^2').replace(/³/g, '^3')
    .replace(/√/g, 'sqrt')
    .replace(/\$/g, '')
    .replace(/\s+/g, '')
    .replace(/^[a-z]=/, '');   // "x=2" counts as "2"

  function toNumber(s) {
    const t = String(s).replace(',', '.');
    const frac = /^(-?\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(t);
    if (frac) { const d = parseFloat(frac[2]); return d === 0 ? NaN : parseFloat(frac[1]) / d; }
    return /^-?\d+(?:\.\d+)?$/.test(t) ? parseFloat(t) : NaN;
  }

  function sameValue(a, b) {
    const x = toNumber(a), y = toNumber(b);
    if (!Number.isNaN(x) && !Number.isNaN(y)) return Math.abs(x - y) <= 1e-6 * Math.max(1, Math.abs(x), Math.abs(y));
    return a === b;
  }

  /** True when the typed text matches one of the accepted alternatives, written like "Mitochondrium|Mitochondrien". */
  function gapMatches(input, answer) {
    const given = normalize(input);
    if (!given) return false;
    return String(answer).split('|').some((alt) => sameValue(given, normalize(alt)));
  }

  // "2; 3", "2 und 3", "2 or 3" are lists of answers. With alsoComma, "2,3" is read as a list too.
  function parseList(raw, alsoComma) {
    let items = String(raw ?? '').toLowerCase().split(/;|\bund\b|\boder\b|\band\b|\bor\b/);
    if (alsoComma) items = items.flatMap((x) => x.split(','));
    return items.map(normalize).filter(Boolean);
  }

  function sameSet(a, b) {
    if (!a.length || a.length !== b.length) return false;
    const rest = b.slice();
    for (const x of a) {
      const idx = rest.findIndex((y) => sameValue(x, y));
      if (idx === -1) return false;
      rest.splice(idx, 1);
    }
    return true;
  }

  /** True when the typed answer equals one of the accepted spellings, in any order for several solutions. */
  function solveMatches(input, accept) {
    const forms = [parseList(input, false), parseList(input, true)];
    return (accept || []).some((ref) => {
      const want = parseList(ref, false);
      return forms.some((f) => sameSet(f, want));
    });
  }

  window.KBMath = { html, answerHtml, gapMatches, solveMatches, looksLikeMaths };
})();
