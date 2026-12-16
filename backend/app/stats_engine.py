from __future__ import annotations

import math
from collections import Counter
from typing import Iterable, Sequence

MCQ_LABELS = ("A", "B", "C", "D")


def wilson_ci(k: int, n: int, z: float = 1.959963984540054) -> tuple[float, float]:
    """Compute exact 95% Wilson score confidence interval for binomial proportion."""
    if n <= 0:
        return (0.0, 0.0)
    p = k / n
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + z2 / (4.0 * n)) / n)) / denom
    return (max(0.0, center - half), min(1.0, center + half))


def percentile(values: Sequence[float], pct: float) -> float:
    """Linear-interpolated percentile (pct in [0, 100])."""
    if not values:
        return 0.0
    ordered = sorted(values)
    if len(ordered) == 1:
        return float(ordered[0])
    rank = (pct / 100.0) * (len(ordered) - 1)
    lo = int(math.floor(rank))
    hi = int(math.ceil(rank))
    if lo == hi:
        return float(ordered[lo])
    frac = rank - lo
    return float(ordered[lo] * (1.0 - frac) + ordered[hi] * frac)


def macro_f1(
    y_true: Sequence[str],
    y_pred: Sequence[str],
    labels: Sequence[str] = MCQ_LABELS,
) -> float:
    """Compute Macro-F1 over specified label set."""
    if not y_true:
        return 0.0
    f1s: list[float] = []
    for label in labels:
        tp = sum(1 for t, p in zip(y_true, y_pred) if t == label and p == label)
        fp = sum(1 for t, p in zip(y_true, y_pred) if t != label and p == label)
        fn = sum(1 for t, p in zip(y_true, y_pred) if t == label and p != label)
        if tp == 0 and fp == 0 and fn == 0:
            continue
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        f1s.append(f1)
    return sum(f1s) / len(f1s) if f1s else 0.0


def _regularized_gamma_p(a: float, x: float) -> float:
    """Lower regularized incomplete gamma P(a, x) via series expansion."""
    if x <= 0.0:
        return 0.0
    gln = math.lgamma(a)
    ap = a
    term = 1.0 / a
    total = term
    for _ in range(200):
        ap += 1.0
        term *= x / ap
        total += term
        if abs(term) < abs(total) * 1e-12:
            break
    return total * math.exp(-x + a * math.log(x) - gln)


def _regularized_gamma_q(a: float, x: float) -> float:
    """Upper regularized incomplete gamma Q(a, x) via Lentz continued fraction."""
    if x <= 0.0:
        return 1.0
    if x < a + 1.0:
        return max(0.0, min(1.0, 1.0 - _regularized_gamma_p(a, x)))
    gln = math.lgamma(a)
    b = x + 1.0 - a
    c = 1.0 / 1e-30
    d = 1.0 / b
    h = d
    for i in range(1, 200):
        an = -i * (i - a)
        b += 2.0
        d = an * d + b
        if abs(d) < 1e-30:
            d = 1e-30
        c = b + an / c
        if abs(c) < 1e-30:
            c = 1e-30
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-12:
            break
    return max(0.0, min(1.0, math.exp(-x + a * math.log(x) - gln) * h))


def chi2_survival(stat: float, df: int) -> float:
    """Upper-tail p-value P(Chi2_df >= stat)."""
    if stat <= 0.0 or df <= 0:
        return 1.0
    return _regularized_gamma_q(df / 2.0, stat / 2.0)


def chi2_goodness_of_fit(observed: Sequence[float], expected: Sequence[float]) -> tuple[float, float]:
    """Pearson Chi-Square goodness-of-fit test returning (chi2_stat, p_value)."""
    pairs = [(o, e) for o, e in zip(observed, expected) if e > 0]
    if len(pairs) < 2:
        return (0.0, 1.0)
    stat = sum(((o - e) ** 2) / e for o, e in pairs)
    p_val = chi2_survival(stat, len(pairs) - 1)
    return (stat, p_val)


def option_bias_test(
    y_true: Sequence[str],
    y_pred: Sequence[str],
    labels: Sequence[str] = MCQ_LABELS,
) -> dict:
    """Audit option position bias of predicted answers against ground-truth distribution."""
    valid_gt = [g for g in y_true if g in labels]
    valid_pred = [p for p in y_pred if p in labels]
    n_gt = len(valid_gt)
    n_pred = len(valid_pred)

    gt_counts = Counter(valid_gt)
    pred_counts = Counter(valid_pred)

    gt_dist = {lbl: round((gt_counts[lbl] / n_gt) * 100.0, 2) if n_gt else 0.0 for lbl in labels}
    pred_dist = {lbl: round((pred_counts[lbl] / n_pred) * 100.0, 2) if n_pred else 0.0 for lbl in labels}

    if n_gt == 0 or n_pred == 0:
        return {
            "valid_predictions": n_pred,
            "gt_distribution": gt_dist,
            "pred_distribution": pred_dist,
            "chi2": 0.0,
            "p_value": 1.0,
            "is_biased": False,
        }

    expected = [(gt_counts[lbl] / n_gt) * n_pred for lbl in labels]
    observed = [float(pred_counts[lbl]) for lbl in labels]
    chi2_stat, p_val = chi2_goodness_of_fit(observed, expected)

    return {
        "valid_predictions": n_pred,
        "gt_distribution": gt_dist,
        "pred_distribution": pred_dist,
        "chi2": round(chi2_stat, 4),
        "p_value": round(p_val, 5),
        "is_biased": p_val < 0.05,
    }


def _significance_badge(p_value: float) -> str:
    if p_value < 0.001:
        return "***"
    if p_value < 0.01:
        return "**"
    if p_value < 0.05:
        return "*"
    if p_value < 0.10:
        return "边缘显著"
    return "ns"


def mcnemar_paired_test(outcomes_a: Sequence[bool], outcomes_b: Sequence[bool]) -> dict:
    """
    Exact two-sided McNemar test on paired binary outcomes (Run A vs Run B).
    - b = A right, B wrong
    - c = A wrong, B right
    - delta = acc(B) - acc(A)
    """
    n = min(len(outcomes_a), len(outcomes_b))
    if n == 0:
        return {
            "n_paired": 0,
            "both_correct": 0,
            "both_wrong": 0,
            "a_right_b_wrong": 0,
            "a_wrong_b_right": 0,
            "acc_a": 0.0,
            "acc_b": 0.0,
            "delta_b_minus_a": 0.0,
            "chi2_cc": 0.0,
            "p_value": 1.0,
            "significance": "ns",
        }

    both_correct = 0
    both_wrong = 0
    b = 0  # A right, B wrong
    c = 0  # A wrong, B right
    for a_ok, b_ok in zip(outcomes_a[:n], outcomes_b[:n]):
        if a_ok and b_ok:
            both_correct += 1
        elif (not a_ok) and (not b_ok):
            both_wrong += 1
        elif a_ok and (not b_ok):
            b += 1
        else:
            c += 1

    discordant = b + c
    if discordant == 0:
        p_val = 1.0
        chi2_cc = 0.0
    else:
        # Exact two-sided binomial p-value for McNemar's test
        k = min(b, c)
        if discordant <= 1000:
            tail = sum(math.comb(discordant, i) for i in range(0, k + 1)) * (0.5 ** discordant)
            p_val = min(1.0, 2.0 * tail)
            chi2_cc = ((abs(b - c) - 1.0) ** 2) / discordant if abs(b - c) > 0 else 0.0
        else:
            chi2_cc = ((abs(b - c) - 1.0) ** 2) / discordant if abs(b - c) > 0 else 0.0
            p_val = chi2_survival(chi2_cc, 1)

    acc_a = (both_correct + b) / n
    acc_b = (both_correct + c) / n

    return {
        "n_paired": n,
        "both_correct": both_correct,
        "both_wrong": both_wrong,
        "a_right_b_wrong": b,
        "a_wrong_b_right": c,
        "acc_a": round(acc_a * 100.0, 2),
        "acc_b": round(acc_b * 100.0, 2),
        "delta_b_minus_a": round((acc_b - acc_a) * 100.0, 2),
        "chi2_cc": round(chi2_cc, 4),
        "p_value": round(p_val, 5),
        "significance": _significance_badge(p_val),
    }


def _kappa_interpretation(kappa: float) -> str:
    if kappa < 0.0:
        return "低于随机一致 (Poor)"
    if kappa < 0.21:
        return "微弱一致 (Slight)"
    if kappa < 0.41:
        return "一般一致 (Fair)"
    if kappa < 0.61:
        return "中度一致 (Moderate)"
    if kappa < 0.81:
        return "高度一致 (Substantial)"
    return "几乎完全一致 (Almost Perfect)"


def cohens_kappa_and_confusion(
    human_labels: Sequence[str],
    judge_labels: Sequence[str],
    categories: Iterable[str],
) -> dict:
    """Compute Cohen's Kappa, raw agreement, confusion matrix, and calibrated distributions."""
    cats = list(categories)
    paired = [
        (h, j)
        for h, j in zip(human_labels, judge_labels)
        if h and j and h in cats and j in cats
    ]
    n = len(paired)
    matrix = {h: {j: 0 for j in cats} for h in cats}
    for h, j in paired:
        matrix[h][j] += 1

    if n == 0:
        return {
            "n_paired": 0,
            "raw_agreement": 0.0,
            "cohens_kappa": 0.0,
            "interpretation": "暂无双标样本",
            "categories": cats,
            "confusion_matrix": matrix,
            "human_distribution": {c: 0 for c in cats},
            "judge_distribution": {c: 0 for c in cats},
            "per_category_recall": {c: None for c in cats},
        }

    agree = sum(1 for h, j in paired if h == j)
    p_o = agree / n
    human_counts = Counter(h for h, _ in paired)
    judge_counts = Counter(j for _, j in paired)
    p_e = sum((human_counts[c] / n) * (judge_counts[c] / n) for c in cats)
    kappa = (p_o - p_e) / (1.0 - p_e) if (1.0 - p_e) > 1e-12 else (1.0 if p_o == 1.0 else 0.0)

    per_category_recall = {}
    for c in cats:
        row_total = human_counts[c]
        per_category_recall[c] = round((matrix[c][c] / row_total) * 100.0, 1) if row_total > 0 else None

    return {
        "n_paired": n,
        "raw_agreement": round(p_o * 100.0, 2),
        "cohens_kappa": round(kappa, 4),
        "interpretation": _kappa_interpretation(kappa),
        "categories": cats,
        "confusion_matrix": matrix,
        "human_distribution": {c: human_counts[c] for c in cats},
        "judge_distribution": {c: judge_counts[c] for c in cats},
        "per_category_recall": per_category_recall,
    }
