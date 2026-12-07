export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  const a = beforeText.split('\n');
  const b = afterText.split('\n');

  // Guard against overly huge files in browser diffing
  if (a.length * b.length > 250000) {
    const result: DiffLine[] = [];
    a.forEach((line, idx) => result.push({ type: 'remove', oldLine: idx + 1, newLine: null, text: line }));
    b.forEach((line, idx) => result.push({ type: 'add', oldLine: null, newLine: idx + 1, text: line }));
    return result;
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const diff: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let oldLn = 1;
  let newLn = 1;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      diff.push({ type: 'context', oldLine: oldLn++, newLine: newLn++, text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ type: 'remove', oldLine: oldLn++, newLine: null, text: a[i] });
      i++;
    } else {
      diff.push({ type: 'add', oldLine: null, newLine: newLn++, text: b[j] });
      j++;
    }
  }

  while (i < m) {
    diff.push({ type: 'remove', oldLine: oldLn++, newLine: null, text: a[i++] });
  }
  while (j < n) {
    diff.push({ type: 'add', oldLine: null, newLine: newLn++, text: b[j++] });
  }

  return diff;
}

export function summarizeDiffStats(diff: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff) {
    if (line.type === 'add') added++;
    if (line.type === 'remove') removed++;
  }
  return { added, removed };
}
