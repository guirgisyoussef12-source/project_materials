"""Strain-gauge analysis: Young's modulus from load/strain points, then material guess.

Setup assumed (the one in the project poster): a cantilever beam clamped at one end,
weights hung at the free end, one strain gauge glued on the top face.

    bending stress at the gauge:   sigma = 6 * F * L / (b * h^2)
    Young's modulus:               E = sigma / strain   (slope of the sigma-strain line)

Units: F in newtons, L / b / h in mm  ->  sigma in MPa.  strain in micro-strain (ue).
Plain Python only, no numpy needed.
"""
import math

from .models import Material


class AnalysisError(ValueError):
    """Raised with a readable message when the data cannot be analysed."""


def _clean_points(points):
    cleaned = []
    for item in points:
        try:
            load, strain = float(item[0]), float(item[1])
        except (TypeError, ValueError, IndexError):
            raise AnalysisError("Each reading must be [load_N, strain_ue].")
        if not (math.isfinite(load) and math.isfinite(strain)):
            raise AnalysisError("Readings contain NaN or infinite values.")
        cleaned.append((load, strain))
    return cleaned


def fit_youngs_modulus(points, width_mm, thickness_mm, arm_length_mm):
    """Least-squares line through (strain, stress); its slope is Young's modulus."""
    width_mm, thickness_mm, arm_length_mm = (
        float(width_mm), float(thickness_mm), float(arm_length_mm)
    )
    if min(width_mm, thickness_mm, arm_length_mm) <= 0:
        raise AnalysisError("Width, thickness and arm length must be positive.")

    pts = _clean_points(points)
    if len(pts) < 3:
        raise AnalysisError("Record at least 3 load steps.")
    if len({round(load, 6) for load, _ in pts}) < 3:
        raise AnalysisError("Use at least 3 different loads.")

    stress_factor = 6.0 * arm_length_mm / (width_mm * thickness_mm ** 2)  # MPa per newton
    xs = [strain for _, strain in pts]                       # micro-strain
    ys = [load * stress_factor for load, _ in pts]           # MPa

    # A gauge on the compression side reads negative: flip so strain grows with load.
    flipped = sum(x * y for x, y in zip(xs, ys)) < 0
    if flipped:
        xs = [-x for x in xs]

    n = len(xs)
    mean_x, mean_y = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mean_x) ** 2 for x in xs)
    if sxx == 0:
        raise AnalysisError("Strain did not change between steps. Check the gauge wiring.")
    sxy = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys))
    slope = sxy / sxx                       # MPa per micro-strain
    intercept = mean_y - slope * mean_x
    if slope <= 0:
        raise AnalysisError("Strain does not increase with load. Check the gauge wiring.")

    residuals = [y - (slope * x + intercept) for x, y in zip(xs, ys)]
    ss_res = sum(r * r for r in residuals)
    ss_tot = sum((y - mean_y) ** 2 for y in ys)
    r_squared = 1 - ss_res / ss_tot if ss_tot else 1.0
    slope_error = math.sqrt(ss_res / (n - 2) / sxx) if n > 2 else 0.0

    # MPa per micro-strain -> GPa:  x 1e6 (ue -> strain) / 1e3 (MPa -> GPa)
    to_gpa = 1e3
    return {
        "modulus_gpa": slope * to_gpa,
        "modulus_error_gpa": slope_error * to_gpa,
        "r_squared": r_squared,
        "intercept_mpa": intercept,
        "max_stress_mpa": max(ys),
        "max_strain_ue": max(xs),
        "strain_sign_flipped": flipped,
        "points": [{"strain": x, "stress": y} for x, y in zip(xs, ys)],
    }


def predict_material(modulus_gpa):
    """Compare the measured modulus with the Material table (SQLite) and rank the matches.

    Each material is a log-normal "bell" around its typical modulus; the width comes from its
    min/max range. Confidence is high only when the match is close AND clearly better than
    the other materials.
    """
    candidates = []
    for material in Material.objects.exclude(youngs_modulus_gpa__isnull=True):
        nominal = material.youngs_modulus_gpa
        if nominal <= 0:
            continue
        low, high = material.modulus_min_gpa, material.modulus_max_gpa
        if low and high and high > low > 0:
            sigma = max(math.log(high / low) / 4.0, 0.08)
        else:
            sigma = 0.25
        z = math.log(modulus_gpa / nominal) / sigma
        candidates.append({
            "name": material.name,
            "modulus_gpa": nominal,
            "score": math.exp(-0.5 * z * z),
        })

    if not candidates:
        return {"name": None, "confidence": None, "closest": None, "ranking": []}

    candidates.sort(key=lambda c: c["score"], reverse=True)
    total = sum(c["score"] for c in candidates)
    best = candidates[0]
    confidence = 100 * best["score"] * (best["score"] / total) if total else 0.0

    ranking = [
        {"name": c["name"], "modulus_gpa": c["modulus_gpa"],
         "share": round(100 * c["score"] / total, 1) if total else 0.0}
        for c in candidates[:3]
    ]
    matched = best["score"] >= 0.05   # within about 2.4 standard deviations
    return {
        "name": best["name"] if matched else None,
        "confidence": round(confidence, 1) if matched else None,
        "closest": best["name"],
        "ranking": ranking,
    }


def analyze(points, width_mm, thickness_mm, arm_length_mm):
    """Fit + prediction in one dict (used by both the preview and the save endpoints)."""
    fit = fit_youngs_modulus(points, width_mm, thickness_mm, arm_length_mm)
    fit["prediction"] = predict_material(fit["modulus_gpa"])
    return fit
