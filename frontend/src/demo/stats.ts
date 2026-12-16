import type { McNemarResult, OptionBiasResult } from '../types';

export const MCQ_LABELS = ['A', 'B', 'C', 'D'] as const;

export function wilsonCI(k: number, n: number, z = 1.959963984540054): [number, number] {
  if (n <= 0) return [0, 0];
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export function percentile(values: number[], pct: number): number {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  if (ordered.length === 1) return ordered[0];
  const rank = (pct / 100) * (ordered.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return ordered[lo];
  const frac = rank - lo;
  return ordered[lo] * (1 - frac) + ordered[hi] * frac;
}

export function macroF1(yTrue: string[], yPred: string[], labels: readonly string[] = MCQ_LABELS): number {
  if (!yTrue.length) return 0;
  const f1s: number[] = [];
  for (const label of labels) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < yTrue.length; i++) {
      if (yTrue[i] === label && yPred[i] === label) tp++;
      else if (yTrue[i] !== label && yPred[i] === label) fp++;
      else if (yTrue[i] === label && yPred[i] !== label) fn++;
    }
    if (tp === 0 && fp === 0 && fn === 0) continue;
    const prec = tp + fp > 0 ? tp / (tp + fp) : 0;
    const rec = tp + fn > 0 ? tp / (tp + fn) : 0;
    f1s.push(prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0);
  }
  return f1s.length ? f1s.reduce((a, b) => a + b, 0) / f1s.length : 0;
}

// Lanczos approximation for ln(Gamma(z))
function lgamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - lgamma(1 - z);
  }
  const zm1 = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i++) {
    x += p[i] / (zm1 + i);
  }
  const t = zm1 + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

function regularizedGammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const gln = lgamma(a);
  let ap = a;
  let term = 1 / a;
  let total = term;
  for (let i = 0; i < 200; i++) {
    ap += 1;
    term *= x / ap;
    total += term;
    if (Math.abs(term) < Math.abs(total) * 1e-12) break;
  }
  return total * Math.exp(-x + a * Math.log(x) - gln);
}

function regularizedGammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) return Math.max(0, Math.min(1, 1 - regularizedGammaP(a, x)));
  const gln = lgamma(a);
  let b = x + 1 - a;
  let c = 1 / 1e-30;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 200; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = b + an / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-12) break;
  }
  return Math.max(0, Math.min(1, Math.exp(-x + a * Math.log(x) - gln) * h));
}

export function chi2Survival(stat: number, df: number): number {
  if (stat <= 0 || df <= 0) return 1;
  return regularizedGammaQ(df / 2, stat / 2);
}

export function chi2GoodnessOfFit(observed: number[], expected: number[]): [number, number] {
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < Math.min(observed.length, expected.length); i++) {
    if (expected[i] > 0) pairs.push([observed[i], expected[i]]);
  }
  if (pairs.length < 2) return [0, 1];
  const stat = pairs.reduce((acc, [o, e]) => acc + ((o - e) ** 2) / e, 0);
  return [stat, chi2Survival(stat, pairs.length - 1)];
}

export function optionBiasTest(yTrue: string[], yPred: string[]): OptionBiasResult {
  const labelSet = new Set<string>(MCQ_LABELS);
  const validGt = yTrue.filter((g) => labelSet.has(g));
  const validPred = yPred.filter((p) => labelSet.has(p));
  const nGt = validGt.length;
  const nPred = validPred.length;

  const gtCounts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
  const predCounts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
  for (const g of validGt) gtCounts[g]++;
  for (const p of validPred) predCounts[p]++;

  const gtDistribution: Record<string, number> = {};
  const predDistribution: Record<string, number> = {};
  for (const lbl of MCQ_LABELS) {
    gtDistribution[lbl] = nGt ? Number(((gtCounts[lbl] / nGt) * 100).toFixed(2)) : 0;
    predDistribution[lbl] = nPred ? Number(((predCounts[lbl] / nPred) * 100).toFixed(2)) : 0;
  }

  if (!nGt || !nPred) {
    return {
      valid_predictions: nPred,
      gt_distribution: gtDistribution,
      pred_distribution: predDistribution,
      chi2: 0,
      p_value: 1,
      is_biased: false,
    };
  }

  const expected = MCQ_LABELS.map((lbl) => (gtCounts[lbl] / nGt) * nPred);
  const observed = MCQ_LABELS.map((lbl) => predCounts[lbl]);
  const [stat, pVal] = chi2GoodnessOfFit(observed, expected);
  return {
    valid_predictions: nPred,
    gt_distribution: gtDistribution,
    pred_distribution: predDistribution,
    chi2: Number(stat.toFixed(4)),
    p_value: Number(pVal.toFixed(5)),
    is_biased: pVal < 0.05,
  };
}

function significanceBadge(p: number): string {
  if (p < 0.001) return '***';
  if (p < 0.01) return '**';
  if (p < 0.05) return '*';
  if (p < 0.1) return '边缘显著';
  return 'ns';
}

function logComb(n: number, k: number): number {
  return lgamma(n + 1) - lgamma(k + 1) - lgamma(n - k + 1);
}

export function mcnemarPairedTest(outcomesA: boolean[], outcomesB: boolean[]): McNemarResult {
  const n = Math.min(outcomesA.length, outcomesB.length);
  if (n === 0) {
    return {
      n_paired: 0,
      both_correct: 0,
      both_wrong: 0,
      a_right_b_wrong: 0,
      a_wrong_b_right: 0,
      acc_a: 0,
      acc_b: 0,
      delta_b_minus_a: 0,
      chi2_cc: 0,
      p_value: 1,
      significance: 'ns',
    };
  }
  let bothCorrect = 0;
  let bothWrong = 0;
  let b = 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const aOk = outcomesA[i];
    const bOk = outcomesB[i];
    if (aOk && bOk) bothCorrect++;
    else if (!aOk && !bOk) bothWrong++;
    else if (aOk && !bOk) b++;
    else c++;
  }

  const discordant = b + c;
  let pVal = 1;
  let chi2Cc = 0;
  if (discordant > 0) {
    chi2Cc = Math.abs(b - c) > 0 ? ((Math.abs(b - c) - 1) ** 2) / discordant : 0;
    if (discordant <= 1000) {
      const k = Math.min(b, c);
      let tail = 0;
      const logHalfN = discordant * Math.log(0.5);
      for (let i = 0; i <= k; i++) {
        tail += Math.exp(logComb(discordant, i) + logHalfN);
      }
      pVal = Math.min(1, 2 * tail);
    } else {
      pVal = chi2Survival(chi2Cc, 1);
    }
  }

  const accA = (bothCorrect + b) / n;
  const accB = (bothCorrect + c) / n;
  return {
    n_paired: n,
    both_correct: bothCorrect,
    both_wrong: bothWrong,
    a_right_b_wrong: b,
    a_wrong_b_right: c,
    acc_a: Number((accA * 100).toFixed(2)),
    acc_b: Number((accB * 100).toFixed(2)),
    delta_b_minus_a: Number(((accB - accA) * 100).toFixed(2)),
    chi2_cc: Number(chi2Cc.toFixed(4)),
    p_value: Number(pVal.toFixed(5)),
    significance: significanceBadge(pVal),
  };
}

function kappaInterpretation(k: number): string {
  if (k < 0) return '低于随机一致 (Poor)';
  if (k < 0.21) return '微弱一致 (Slight)';
  if (k < 0.41) return '一般一致 (Fair)';
  if (k < 0.61) return '中度一致 (Moderate)';
  if (k < 0.81) return '高度一致 (Substantial)';
  return '几乎完全一致 (Almost Perfect)';
}

export function cohensKappaAndConfusion(
  humanLabels: string[],
  judgeLabels: string[],
  categories: string[],
) {
  const catSet = new Set(categories);
  const paired: Array<[string, string]> = [];
  for (let i = 0; i < Math.min(humanLabels.length, judgeLabels.length); i++) {
    const h = humanLabels[i];
    const j = judgeLabels[i];
    if (h && j && catSet.has(h) && catSet.has(j)) paired.push([h, j]);
  }

  const matrix: Record<string, Record<string, number>> = {};
  for (const h of categories) {
    matrix[h] = {};
    for (const j of categories) matrix[h][j] = 0;
  }
  for (const [h, j] of paired) matrix[h][j]++;

  const n = paired.length;
  if (n === 0) {
    return {
      n_paired: 0,
      raw_agreement: 0,
      cohens_kappa: 0,
      interpretation: '暂无双标样本',
      categories,
      confusion_matrix: matrix,
      human_distribution: Object.fromEntries(categories.map((c) => [c, 0])),
      judge_distribution: Object.fromEntries(categories.map((c) => [c, 0])),
      per_category_recall: Object.fromEntries(categories.map((c) => [c, null])) as Record<string, number | null>,
    };
  }

  let agree = 0;
  const hCounts: Record<string, number> = Object.fromEntries(categories.map((c) => [c, 0]));
  const jCounts: Record<string, number> = Object.fromEntries(categories.map((c) => [c, 0]));
  for (const [h, j] of paired) {
    if (h === j) agree++;
    hCounts[h]++;
    jCounts[j]++;
  }

  const po = agree / n;
  const pe = categories.reduce((acc, c) => acc + (hCounts[c] / n) * (jCounts[c] / n), 0);
  const kappa = 1 - pe > 1e-12 ? (po - pe) / (1 - pe) : po === 1 ? 1 : 0;

  const perCategoryRecall: Record<string, number | null> = {};
  for (const c of categories) {
    perCategoryRecall[c] = hCounts[c] > 0 ? Number(((matrix[c][c] / hCounts[c]) * 100).toFixed(1)) : null;
  }

  return {
    n_paired: n,
    raw_agreement: Number((po * 100).toFixed(2)),
    cohens_kappa: Number(kappa.toFixed(4)),
    interpretation: kappaInterpretation(kappa),
    categories,
    confusion_matrix: matrix,
    human_distribution: hCounts,
    judge_distribution: jCounts,
    per_category_recall: perCategoryRecall,
  };
}
