// Nested JSON flattener to dotted CSV, single-pass scanner build.
// No JSON.parse object graph and no walk: one scan over the text
// reads keys onto a path stack, leaves become provisional column
// ids plus final cell text. Strings without escapes slice raw,
// escaped strings go through JSON.parse on that token alone.
// Arrays keep their own text less whitespace between tokens,
// which the brief guarantees equals JSON.stringify text. Numbers
// normalise through Number so 1e2 prints as 100. After the scan
// column names sort in JavaScript default order, ids remap, and
// rows emit sparse comma runs. Dotted keys share a column with
// the same nested path, empty objects name no column, null is
// an empty cell that still names its column, LF line ends,
// quote only comma, quote, LF or CR with quotes doubled. The
// scanner class is the mechanism change: the counting trie build
// pays JSON.parse plus a Map walk per key and never timed.
const fs = process.getBuiltinModule('node:fs');
const GAPS = [''];
for (let i = 1; i <= 1024; i++) GAPS.push(GAPS[i - 1] + ',');
const NEEDQ = /[",\n\r]/;

function quote(s) {
  if (!NEEDQ.test(s)) return s;
  return '"' + s.replaceAll('"', '""') + '"';
}

function solve(t) {
  const n = t.length;
  let i = 0;
  const cols = [];
  const colId = new Map();
  const rows = [];
  // Trie node: [children Map, provisional column id, full name].
  // The scanner walks nodes, so a leaf never joins its path.
  const root = [new Map(), -1, ''];

  function skipWs() {
    while (i < n) {
      const c = t.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) i++;
      else break;
    }
  }

  function readString() {
    let j = i + 1;
    let esc = false;
    let high = false;
    while (j < n) {
      const c = t.charCodeAt(j);
      if (c === 92) { esc = true; j += 2; continue; }
      if (c === 34) break;
      if (c > 127) high = true;
      j++;
    }
    const raw = t.slice(i, j + 1);
    i = j + 1;
    if (esc) {
      return JSON.parse(high
        ? Buffer.from(raw, 'latin1').toString('utf8') : raw);
    }
    const body = raw.slice(1, -1);
    return high ? Buffer.from(body, 'latin1').toString('utf8') : body;
  }

  function readArrayRaw() {
    let depth = 0;
    let out = '';
    let seg = i;
    let high = false;
    while (i < n) {
      const c = t.charCodeAt(i);
      if (c > 127) high = true;
      if (c === 34) {
        i++;
        while (i < n) {
          const d = t.charCodeAt(i);
          if (d > 127) high = true;
          if (d === 92) { i += 2; continue; }
          if (d === 34) { i++; break; }
          i++;
        }
        continue;
      }
      if (c === 91 || c === 123) depth++;
      else if (c === 93 || c === 125) {
        depth--;
        if (depth === 0) { i++; break; }
      } else if (c === 32 || c === 10 || c === 13 || c === 9) {
        out += t.slice(seg, i);
        i++;
        seg = i;
        continue;
      }
      i++;
    }
    out += t.slice(seg, i);
    return high ? Buffer.from(out, 'latin1').toString('utf8') : out;
  }

  function leaf(node, cell, pairs) {
    if (node[1] < 0) {
      const seen = colId.get(node[2]);
      if (seen === undefined) {
        node[1] = cols.length;
        cols.push(node[2]);
        colId.set(node[2], node[1]);
      } else node[1] = seen;
    }
    pairs.push(node[1], cell);
  }

  function readValue(node, pairs) {
    skipWs();
    const c = t.charCodeAt(i);
    if (c === 123) { readObject(node, pairs); return; }
    if (c === 91) { leaf(node, quote(readArrayRaw()), pairs); return; }
    if (c === 34) { leaf(node, quote(readString()), pairs); return; }
    let j = i;
    while (j < n) {
      const d = t.charCodeAt(j);
      if (d === 44 || d === 125 || d === 93 ||
          d === 32 || d === 10 || d === 13 || d === 9) break;
      j++;
    }
    const tok = t.slice(i, j);
    i = j;
    if (tok === 'null') leaf(node, '', pairs);
    else if (tok === 'true' || tok === 'false') leaf(node, tok, pairs);
    else leaf(node, String(Number(tok)), pairs);
  }

  function readObject(node, pairs) {
    i++;
    skipWs();
    if (t.charCodeAt(i) === 125) { i++; return; }
    for (;;) {
      skipWs();
      const k = readString();
      skipWs();
      i++;
      let child = node[0].get(k);
      if (child === undefined) {
        child = [new Map(), -1, node[2] ? node[2] + '.' + k : k];
        node[0].set(k, child);
      }
      readValue(child, pairs);
      skipWs();
      if (t.charCodeAt(i) === 44) { i++; continue; }
      i++;
      return;
    }
  }

  skipWs();
  i++;
  skipWs();
  if (t.charCodeAt(i) !== 93) {
    for (;;) {
      const pairs = [];
      skipWs();
      readObject(root, pairs);
      rows.push(pairs);
      skipWs();
      if (t.charCodeAt(i) === 44) { i++; continue; }
      break;
    }
  }

  const order = cols.map((_, x) => x).sort((a, b) =>
    cols[a] < cols[b] ? -1 : cols[a] > cols[b] ? 1 : 0);
  const remap = new Int32Array(cols.length);
  const header = new Array(cols.length);
  for (let x = 0; x < order.length; x++) {
    remap[order[x]] = x;
    header[x] = quote(cols[order[x]]);
  }
  const lines = new Array(rows.length + 1);
  lines[0] = header.join(',');
  const width = cols.length;
  for (let r = 0; r < rows.length; r++) {
    const pairs = rows[r];
    const m = pairs.length / 2;
    if (m === 0) {
      lines[r + 1] = ','.repeat(width > 0 ? width - 1 : 0);
      continue;
    }
    for (let j = 0; j < m; j++) pairs[j * 2] = remap[pairs[j * 2]];
    for (let a = 1; a < m; a++) {
      const idx = pairs[a * 2], cell = pairs[a * 2 + 1];
      let b = a - 1;
      while (b >= 0 && pairs[b * 2] > idx) {
        pairs[b * 2 + 2] = pairs[b * 2];
        pairs[b * 2 + 3] = pairs[b * 2 + 1];
        b--;
      }
      pairs[b * 2 + 2] = idx;
      pairs[b * 2 + 3] = cell;
    }
    const parts = [];
    let prev = 0;
    for (let j = 0; j < m; j++) {
      const idx = pairs[j * 2];
      const gap = j === 0 ? idx : idx - prev;
      parts.push(GAPS[gap] || ','.repeat(gap));
      parts.push(pairs[j * 2 + 1]);
      prev = idx;
    }
    const tail = width - 1 - prev;
    parts.push(GAPS[tail] || ','.repeat(tail));
    lines[r + 1] = parts.join('');
  }
  return lines.join('\n') + '\n';
}

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
for (const f of fs.readdirSync(inDir)) {
  if (!f.endsWith('.in')) continue;
  const text = fs.readFileSync(inDir + '/' + f, 'latin1');
  fs.writeFileSync(outDir + '/' + f.slice(0, -3) + '.out', solve(text));
}
process.exit(0);
