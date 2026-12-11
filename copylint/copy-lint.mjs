#!/usr/bin/env node
// copylint: gate public prose against the FaberOps copy rules.
//
// It fails on banned place names, wrong brand spellings, the v2 marketing labels, company
// size framing, @faber mentions, the old domain and the forbidden dash, semicolon and
// ellipsis characters. Every hit is printed as
// file:line:col:rule followed by guidance and the match. In GitHub Actions it also becomes an ::error
// annotation.
//
// What is not scanned, and why:
//   - code blocks and inline code spans in Markdown: they carry API names, not prose. The
//     one exception is @faber mentions, which are flagged in code too because readers copy
//     those commands into comments
//   - URLs: a link target may legitimately contain a repository, a host or a version
//     segment. The one exception is home-operations.com, the banned domain, which is
//     flagged wherever it appears
//   - lines carrying the copylint-disable-line marker, for legitimate quotes of a
//     banned term
//   - the three dots and semicolon rules apply to prose-only extensions. In code files
//     "..." is nearly always a spread or a shell glob and ";" ends a statement, so the
//     rules would fire on code. An HTML entity such as &amp; is not a semicolon
//
// Usage: node copy-lint.mjs [--root DIR] [--paths P...] [--extensions E...]
//        [--exclude P...] [--prose-only-extensions E...]
// Each option also reads COPYLINT_PATHS, COPYLINT_EXTENSIONS, COPYLINT_EXCLUDE and
// COPYLINT_PROSE_ONLY_EXTENSIONS. Values may be separated by newlines or, for
// extensions, commas. Flags win over the environment, the environment over defaults.
import fs from 'node:fs';
import path from 'node:path';

const DISABLE_MARKER = 'copylint-disable-line';
const SKIPPED_DIR_NAMES = new Set(['.git', 'node_modules']);
const COMPANY_SIZE_MESSAGE = 'do not describe FaberOps by its size, describe the work instead';
const SELF_SUBJECT_COPULA = String.raw`\b(?:we[ \t]+are|we['\u2019]re|FaberOps[ \t]+is)(?:[ \t]+(?:still|just|only|currently|now|not|really|truly|intentionally|deliberately|proudly)){0,2}(?:[ \t]+(?:a|an|the))?(?:[ \t]+(?:very|really|quite|pretty|super|extremely)){0,2}[ \t]+`;
const SELF_SUBJECT_POSSESSIVE = String.raw`\bour(?:[ \t]+(?:own|very|really|quite|pretty|super|extremely)){0,2}[ \t]+`;
const SELF_SIZE_WORD = String.raw`\b(?:small[- ]team|tiny[- ]team|one[- ]person|one[- ]man|one[- ]woman|single[- ]person)\b(?![- ]company\b)`;

const DEFAULTS = {
  paths: '.',
  extensions: '.md,.mdx',
  exclude: '',
  proseOnlyExtensions: '.md,.mdx',
};

const OPTIONS = {
  '--root': 'root',
  '--paths': 'paths',
  '--extensions': 'extensions',
  '--exclude': 'exclude',
  '--prose-only-extensions': 'proseOnlyExtensions',
};

const ENV_NAMES = {
  paths: 'COPYLINT_PATHS',
  extensions: 'COPYLINT_EXTENSIONS',
  exclude: 'COPYLINT_EXCLUDE',
  proseOnlyExtensions: 'COPYLINT_PROSE_ONLY_EXTENSIONS',
};

const RULES = [
  // Capitalised city and country names. A name joined to a slash, hyphen, underscore or
  // dot is an identifier, not prose: time zones (Europe/Warsaw), locales (en-US, en_GB),
  // standards (US-ASCII) and hosts. Languages and demonyms are not places and pass.
  {
    id: 'place-name',
    message: 'city and country names are not allowed, use EU where a region is needed',
    pattern:
      /(?<![\w./-])(?:Czech\s+Republic|Silicon\s+Valley|United\s+Kingdom|Great\s+Britain|San\s+Francisco|United\s+States|Netherlands|New\s+Zealand|Switzerland|Bratislava|Copenhagen|Luxembourg|Amsterdam|Australia|Bangalore|Barcelona|Bucharest|Frankfurt|Lithuania|Ljubljana|Singapore|Stockholm|Brussels|Budapest|Bulgaria|Helsinki|New\s+York|Portugal|Scotland|Slovakia|Slovenia|Valletta|America|Austria|Belgium|Britain|Croatia|Czechia|Denmark|England|Estonia|Finland|Germany|Hamburg|Holland|Hungary|Iceland|Ireland|Nicosia|Romania|Seattle|Tallinn|Toronto|Ukraine|Vilnius|Wroclaw|Wrocław|Berlin|Boston|Brazil|Canada|Cyprus|Dublin|France|Gdansk|Gdańsk|Geneva|Greece|Israel|Krakow|Kraków|Latvia|Lisbon|London|Madrid|Mexico|Munich|Norway|Poland|Poznan|Poznań|Prague|Russia|Sweden|Sydney|Vienna|Warsaw|Zagreb|Zurich|China|India|Italy|Japan|Korea|Malta|Milan|Paris|Spain|Tokyo|Wales|Lodz|Oslo|Riga|Rome|Łódź|USA|UK|US)(?![\w/-]|\.\w)/g,
  },
  { id: 'brand-faberops', message: 'write FaberOps', pattern: /\bFaberops\b/g },
  { id: 'brand-cli-name', message: 'write faberctl for the CLI', pattern: /\bfaberopsctl\b/gi },
  { id: 'brand-faberops-caps', message: 'write FaberOps', pattern: /\bFABEROPS\b/g },
  {
    id: 'catalog-v2',
    message: 'write Catalog, or use the full release version',
    pattern: /\bcatalogs?\s+v2\b(?!\.\d)/gi,
  },
  {
    id: 'catalogs-v2',
    message: 'write Catalog, or use the full release version',
    pattern: /\bcatalogs?\s*\(\s*v2\s*\)/gi,
  },
  { id: 'faber-v2', message: 'write Faber, or use the full release version', pattern: /\bfaber\s+v2\b(?!\.\d)/gi },
  {
    id: 'product-v2',
    message: 'use the product name without v2, or use the full release version',
    pattern: /\b(?:proba|(?:shadow\s+)?scorecard)\s+v2\b(?!\.\d)/gi,
  },
  // Company size framing. Whole words only, hyphen or space, any case: "day-one manifest"
  // and "someone" are not matches. A phrase that names a founder or a company is framing
  // by size wherever it appears.
  {
    id: 'company-size',
    message: COMPANY_SIZE_MESSAGE,
    pattern:
      /\b(?:solo[- ]founder|single[- ]founder|sole[- ]founder|one[- ]person[- ]company|one[- ]man[- ]company|one[- ]woman[- ]company)\b/gi,
  },
  // The size words that can also describe the reader's team are flagged only when they
  // directly describe us after "we are", "we're", "our" or "FaberOps is", not when the
  // sentence talks about another team.
  {
    id: 'company-size',
    message: COMPANY_SIZE_MESSAGE,
    pattern: new RegExp(`(?<=${SELF_SUBJECT_COPULA}|${SELF_SUBJECT_POSSESSIVE})${SELF_SIZE_WORD}`, 'gi'),
  },
  // @faber is an unrelated account. Flagged in code spans and blocks too because readers
  // copy those commands into comments. Longer handles and email addresses pass.
  {
    id: 'faber-mention',
    message: 'do not mention @faber, use @faberops-bot instead',
    pattern: /(?<![\w.+-])@faber(?![\w-]|\.\w)/gi,
    includeCode: true,
  },
  {
    id: 'old-domain',
    message: 'use faberops.dev for FaberOps links',
    pattern: /home-operations\.com/gi,
    ignoreUrlExclusion: true,
  },
  { id: 'em-dash', message: 'replace the em dash with a comma or start a new sentence', pattern: /\u2014/g },
  { id: 'en-dash', message: 'use a hyphen in a compound or write to in a range', pattern: /\u2013/g },
  { id: 'ellipsis-character', message: 'finish the sentence or remove the ellipsis', pattern: /\u2026/g },
  { id: 'three-dots', message: 'finish the sentence or remove the three dots', pattern: /\.{3}/g, proseOnly: true },
  {
    id: 'semicolon',
    message: 'split the sentence or join the clauses with a conjunction',
    pattern: /(?<!&#?\w{1,10});/g,
    proseOnly: true,
  },
];

const URL_PATTERN = /\b(?:https?|ftp|oci|git|ssh|mailto):[^\s"'<>()]+|\bwww\.[^\s"'<>()]+/g;

const parseArgs = (argv) => {
  const given = {};
  let current = null;
  for (const arg of argv) {
    if (arg.startsWith('--')) {
      if (!(arg in OPTIONS)) throw new Error(`unknown option ${arg}`);
      current = OPTIONS[arg];
      given[current] = given[current] ?? [];
    } else if (current) {
      given[current].push(arg);
    } else {
      throw new Error(`unexpected argument ${arg}`);
    }
  }
  return given;
};

const splitList = (value, { commas }) =>
  value
    .split(commas ? /[\n,]/ : /\n/)
    .map((item) => item.trim())
    .filter(Boolean);

const resolveList = (given, key, { commas = false } = {}) => {
  if (given[key] !== undefined) return given[key].flatMap((v) => splitList(v, { commas }));
  const fromEnv = process.env[ENV_NAMES[key]];
  if (fromEnv !== undefined && fromEnv.trim() !== '') return splitList(fromEnv, { commas });
  return splitList(DEFAULTS[key], { commas });
};

const normalizeExtension = (ext) => (ext.startsWith('.') ? ext : `.${ext}`);

const normalizePrefix = (value) => value.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');

const blank = (text) => text.replace(/[^\n]/g, ' ');

// Markdown code: fenced blocks and inline code spans are code, not prose. Blanking keeps
// every character offset, so line and column numbers of the remaining text stay correct.
const stripInlineCode = (text) => text.replace(/`+[^`\n]*`+/g, (span) => blank(span));

const stripMarkdownCode = (text) => {
  let out = text;
  out = out.replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[^\n]*$/gm, (block) => blank(block));
  out = out.replace(/`+[^`\n]*`+/g, (span) => blank(span));
  return out;
};

// HTML-like files: <code> and <pre> elements are code, not prose. Blanked like Markdown code.
const stripHtmlCode = (text) => text.replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, (block) => blank(block));

const escapeData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProperty = (s) => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

const main = () => {
  const given = parseArgs(process.argv.slice(2));
  const root = path.resolve(given.root?.[0] ?? process.cwd());
  const roots = resolveList(given, 'paths').map(normalizePrefix);
  const extensions = new Set(resolveList(given, 'extensions', { commas: true }).map(normalizeExtension));
  const proseExtensions = new Set(resolveList(given, 'proseOnlyExtensions', { commas: true }).map(normalizeExtension));
  const excludes = resolveList(given, 'exclude')
    .map(normalizePrefix)
    .filter((p) => p !== '');

  const isExcluded = (rel) => excludes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));

  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`root is not a directory: ${JSON.stringify(root)}`);
  }
  if (roots.length === 0) throw new Error('at least one path is required');
  const missing = roots.filter((rel) => !fs.existsSync(path.join(root, rel)));
  if (missing.length) {
    throw new Error(`paths not found: ${missing.map((rel) => JSON.stringify(rel)).join(', ')}`);
  }

  const listFiles = (rel) => {
    const abs = path.join(root, rel);
    if (fs.statSync(abs).isFile()) return isExcluded(rel) ? [] : [rel];
    const out = [];
    const walk = (dirAbs, dirRel) => {
      for (const entry of fs.readdirSync(dirAbs, { withFileTypes: true })) {
        if (SKIPPED_DIR_NAMES.has(entry.name)) continue;
        const childRel = dirRel === '' ? entry.name : `${dirRel}/${entry.name}`;
        if (isExcluded(childRel)) continue;
        if (entry.isDirectory()) walk(path.join(dirAbs, entry.name), childRel);
        else if (entry.isFile() && extensions.has(path.extname(entry.name))) out.push(childRel);
      }
    };
    walk(abs, rel === '.' ? '' : rel);
    return out;
  };

  const files = [...new Set(roots.flatMap(listFiles))];
  const hits = [];

  for (const rel of files) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8');
    const isProse = proseExtensions.has(path.extname(rel));
    const isMarkdown = ['.md', '.mdx'].includes(path.extname(rel));
    // Code is not prose in any file: Markdown fences and backtick spans, <code> and <pre>.
    const text = stripHtmlCode(isMarkdown ? stripMarkdownCode(raw) : stripInlineCode(raw));
    const lines = text.split('\n');
    const rawLines = raw.split('\n');
    const lineStarts = [];
    let offset = 0;
    for (const line of lines) {
      lineStarts.push(offset);
      offset += line.length + 1;
    }
    const lineIndexOf = (index) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= index) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const findUrls = (input) => [...input.matchAll(URL_PATTERN)].map((m) => [m.index, m.index + m[0].length]);
    const urls = findUrls(text);
    const rawUrls = findUrls(raw);
    const inUrl = (index, ranges) => ranges.some(([start, end]) => index >= start && index < end);

    for (const rule of RULES) {
      if (rule.proseOnly && !isProse) continue;
      const source = rule.includeCode ? raw : text;
      const urlRanges = rule.includeCode ? rawUrls : urls;
      for (const match of source.matchAll(rule.pattern)) {
        if (!rule.ignoreUrlExclusion && inUrl(match.index, urlRanges)) continue;
        const lineIndex = lineIndexOf(match.index);
        if (rawLines[lineIndex].includes(DISABLE_MARKER)) continue;
        hits.push({
          file: rel,
          line: lineIndex + 1,
          col: match.index - lineStarts[lineIndex] + 1,
          rule: rule.id,
          message: rule.message,
          match: match[0],
        });
      }
    }
  }

  hits.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col || a.rule.localeCompare(b.rule));

  const annotate = process.env.GITHUB_ACTIONS === 'true';
  for (const hit of hits) {
    const match = JSON.stringify(hit.match).replace(
      /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
      (char) => `\\u{${char.codePointAt(0).toString(16)}}`,
    );
    const detail = `${hit.message} (matched ${match})`;
    console.log(`${hit.file}:${hit.line}:${hit.col}:${hit.rule} ${detail}`);
    if (annotate) {
      console.log(
        `::error file=${escapeProperty(hit.file)},line=${hit.line},col=${hit.col},title=${escapeProperty(`copylint ${hit.rule}`)}::${escapeData(detail)}`,
      );
    }
  }

  if (hits.length) {
    const count = new Set(hits.map((h) => h.file)).size;
    console.error(`copylint: ${hits.length} violation(s) in ${count} file(s)`);
    process.exit(1);
  }
  console.log(`copylint: no violations in ${files.length} file(s)`);
};

try {
  main();
} catch (error) {
  console.error(`copylint: ${error.message}`);
  process.exit(2);
}
