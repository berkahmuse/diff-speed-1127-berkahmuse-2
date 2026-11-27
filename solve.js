// diff-speed-1127-berkahmuse-2: a fast drop-in for makefun-diff 1.0.0.
//
// Own implementation of the makefun-diff/1 rule (kit RULES.txt): a text is cut
// after every '\n' (the only separator; '\r' is part of its line) and a last
// line with no '\n' is a line too; the common prefix of lines is kept, then the
// common suffix of the lines left; between them Myers's greedy search from the
// first lines, keeping on each diagonal the path reaching furthest into the old
// text and, when a deletion and an insertion reach the same point, the
// deletion's, never moving past either text's end, pruning no edge diagonal,
// and following every run of lines equal in both as far as it goes; the first
// path to reach both ends is the script. Patch: 'makefun-diff/1
// old=N new=M hunks=H deleted=D inserted=I', hunk lines '@ os ol ns nl',
// '=' kept / '-' deleted / '+' inserted, deletions before insertions per run,
// up to 3 context lines around changes, runs at most 6 kept lines apart share
// a hunk, a line ending its text with no newline is written with one and
// followed by a '%' line. Identical texts are the header line alone.
//
// Speed vs the house baseline (which allocates a linked-list path object per
// (depth, diagonal) step): lines are interned to integer ids once per case,
// the search runs on one flat, reused Int32Array holding one furthest-x value
// per (depth, diagonal) with no per-step allocation, and the edit script is
// rebuilt by backtracking that trace. The choices the search makes are exactly
// the baseline's (same candidates, same deletion-preferred tie-break, same
// diagonal order), so the script — and the patch — are identical.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const CONTEXT = 3;

/** Split text into lines, each keeping its trailing '\n' except a last bare line. */
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    lines.push(text.slice(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** Intern lines to integer ids (one shared table per case, so equal lines share an id). */
function intern(lines, table) {
  const ids = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    let id = table.get(s);
    if (id === undefined) {
      id = table.size;
      table.set(s, id);
    }
    ids[i] = id;
  }
  return ids;
}

/** The trace: one flat Int32Array, row d at offset d*d, entry j = k + d. Reused across calls. */
let vs = new Int32Array(1 << 20);

/** Grow the trace so row d fits; returns the current array. */
function ensureTrace(d) {
  const need = (d + 1) * (d + 1);
  if (vs.length >= need) return vs;
  let size = vs.length;
  while (size < need) size *= 2;
  const next = new Int32Array(size);
  next.set(vs);
  vs = next;
  return vs;
}

/**
 * The edit script of the middle region aIds[a0..a1) into bIds[b0..b1), as
 * [{ kind, count }] runs in order. X values below are counts of old lines
 * consumed (oldPos + 1 in the baseline's terms); a diagonal k has
 * y = x - k new lines consumed. A diagonal entry of -1 means unreachable.
 */
function editRuns(aIds, bIds, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  const A = aIds.subarray(a0, a1);
  const B = bIds.subarray(b0, b1);
  let V = vs;
  // Depth 0: the snake from the start.
  let x = 0;
  let y = 0;
  while (x < n && y < m && A[x] === B[y]) { x++; y++; }
  V[0] = x;
  let D = 0;
  let kf = 0;
  let found = x >= n && y >= m;
  if (!found) {
    const maxEdit = n + m;
    for (let d = 1; d <= maxEdit && !found; d++) {
      V = ensureTrace(d);
      const base = d * d;
      const pbase = (d - 1) * (d - 1);
      for (let j = 0, k = -d; k <= d; k += 2, j += 2) {
        const rm = j > 0 ? V[pbase + j - 2] : -1;
        const ad = j < 2 * d ? V[pbase + j] : -1;
        // Deletion consumes old line rm (0-based); insertion lands at y = ad - k.
        const canRemove = rm !== -1 && rm < n;
        const canAdd = ad !== -1 && ad - k <= m;
        if (!canRemove && !canAdd) { V[base + j] = -1; continue; }
        // Furthest into the old text wins; ties go to the deletion.
        let xx;
        if (canRemove && (!canAdd || rm + 1 >= ad)) xx = rm + 1;
        else xx = ad;
        let yy = xx - k;
        while (xx < n && yy < m && A[xx] === B[yy]) { xx++; yy++; }
        V[base + j] = xx;
        if (xx >= n && yy >= m) { D = d; kf = k; found = true; break; }
      }
    }
    if (!found) throw new Error('makefun-diff: the search ended without reaching both ends');
  }
  // Backtrack the trace into runs, collected in reverse then flipped.
  V = vs;
  const rev = [];
  let cx = V[D * D + kf + D];
  let ck = kf;
  for (let d = D; d >= 1; d--) {
    const pbase = (d - 1) * (d - 1);
    const rm = ck > -d ? V[pbase + ck + d - 2] : -1;
    const ad = ck < d ? V[pbase + ck + d] : -1;
    const canRemove = rm !== -1 && rm < n;
    const canAdd = ad !== -1 && ad - ck <= m;
    let xMid;
    let prevK;
    let isDel;
    if (canRemove && (!canAdd || rm + 1 >= ad)) { isDel = true; xMid = rm + 1; prevK = ck - 1; }
    else { isDel = false; xMid = ad; prevK = ck + 1; }
    const snake = cx - xMid;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push([isDel ? DELETE : INSERT, 1]);
    cx = isDel ? rm : ad;
    ck = prevK;
  }
  if (cx > 0) rev.push([KEEP, cx]);
  rev.reverse();
  const runs = [];
  for (let i = 0; i < rev.length; i++) {
    const kind = rev[i][0];
    const count = rev[i][1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A patch line: op + line, with a '%' line after a line that had no newline. */
function pushLine(out, op, line) {
  if (line.charCodeAt(line.length - 1) === 10) out.push(op, line);
  else out.push(op + line + '\n%\n');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = splitLines(input.old);
  const b = splitLines(input.new);
  const table = new Map();
  const aIds = intern(a, table);
  const bIds = intern(b, table);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(aIds, bIds, prefix, n - suffix, prefix, m - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) pushLine(out, '=', a[at]);
      for (let k = 0; k < c.dels; k++) pushLine(out, '-', a[c.o + k]);
      for (let k = 0; k < c.ins; k++) pushLine(out, '+', b[c.p + k]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, '=', a[at]);
  }
  return out.join('');
}
