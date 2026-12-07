const CONTEXT = 3;
/** Past this many changed lines in the middle, show the block as removed then added. */
const MAX_LCS_CELLS = 4_000_000;

type Op = { kind: " " | "-" | "+"; line: string };

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Line operations for the differing middle of two files, by longest common subsequence. */
function middleOps(a: string[], b: string[]): Op[] {
  if (a.length * b.length > MAX_LCS_CELLS) {
    return [
      ...a.map((line) => ({ kind: "-" as const, line })),
      ...b.map((line) => ({ kind: "+" as const, line })),
    ];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i] as string });
      i++;
      j++;
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number)) {
      ops.push({ kind: "-", line: a[i] as string });
      i++;
    } else {
      ops.push({ kind: "+", line: b[j] as string });
      j++;
    }
  }
  while (i < a.length) ops.push({ kind: "-", line: a[i++] as string });
  while (j < b.length) ops.push({ kind: "+", line: b[j++] as string });
  return ops;
}

/**
 * A unified diff of two texts, as `diff -u` prints it, with three lines of
 * context. Empty when they are the same. Lines shared at the start and end are
 * trimmed first, so a one-entry change in a large config file stays cheap.
 */
export function unifiedDiff(before: string, after: string, label: string): string {
  const a = splitLines(before);
  const b = splitLines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return "";

  const ops: Op[] = [
    ...a.slice(0, start).map((line) => ({ kind: " " as const, line })),
    ...middleOps(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((line) => ({ kind: " " as const, line })),
  ];

  const out = [`--- ${before.length === 0 ? "/dev/null" : label}`, `+++ ${label}`];
  let index = 0;
  let lineA = 1;
  let lineB = 1;
  while (index < ops.length) {
    // Find the next change, then grow a hunk around it while changes stay close.
    let first = index;
    while (first < ops.length && ops[first]?.kind === " ") first++;
    if (first === ops.length) break;
    const hunkStart = Math.max(index, first - CONTEXT);
    for (let k = index; k < hunkStart; k++) {
      lineA++;
      lineB++;
    }
    let hunkEnd = first;
    let quiet = 0;
    for (let k = first; k < ops.length; k++) {
      if (ops[k]?.kind === " ") {
        quiet++;
        if (quiet > CONTEXT * 2) break;
      } else {
        quiet = 0;
        hunkEnd = k;
      }
    }
    const stop = Math.min(ops.length, hunkEnd + CONTEXT + 1);
    const body = ops.slice(hunkStart, stop);
    const countA = body.filter((op) => op.kind !== "+").length;
    const countB = body.filter((op) => op.kind !== "-").length;
    out.push(
      `@@ -${countA === 0 ? lineA - 1 : lineA},${countA} +${countB === 0 ? lineB - 1 : lineB},${countB} @@`,
    );
    for (const op of body) out.push(`${op.kind}${op.line}`);
    lineA += countA;
    lineB += countB;
    index = stop;
  }
  return `${out.join("\n")}\n`;
}
