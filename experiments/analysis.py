"""Math for the strain-gauge test. No Django here, so it is easy to test."""
import math


def mean(values):
    return sum(values) / len(values)


def compute_delta(readings, baseline_seconds=2.0, final_seconds=2.0):
    """Change in the sensor reading caused by the weight.

    readings: list of [time_seconds, value].
    baseline = average of the first `baseline_seconds` (no weight yet).
    final    = average of the last `final_seconds` (weight hanging, signal settled).
    Returns (baseline, final, delta) or None if there is not enough data.
    """
    if len(readings) < 10:
        return None
    end = readings[-1][0]
    first = [v for t, v in readings if t <= readings[0][0] + baseline_seconds]
    last = [v for t, v in readings if t >= end - final_seconds]
    if not first or not last:
        return None
    baseline, final = mean(first), mean(last)
    return baseline, final, final - baseline


def estimate_modulus(delta, weight_g, ref_delta, ref_weight_g, ref_modulus_gpa):
    """Young's modulus of the sample, compared with a reference test.

    Same strip size and same position => strain is proportional to load / E.
    So: E = E_ref * (ref_delta / ref_weight) / (delta / weight).
    """
    if not delta or not weight_g or not ref_delta or not ref_weight_g:
        return None
    per_gram = abs(delta) / weight_g
    ref_per_gram = abs(ref_delta) / ref_weight_g
    if per_gram == 0:
        return None
    return ref_modulus_gpa * ref_per_gram / per_gram


def closest_material(modulus_gpa, materials):
    """Pick the material with the nearest Young's modulus.

    materials: iterable of objects with .name and .youngs_modulus_gpa.
    Returns (material, similarity 0-100) or (None, 0).
    The similarity is a simple score: 100 when equal, lower as the gap grows.
    """
    best, best_gap = None, None
    for m in materials:
        if m.youngs_modulus_gpa:
            gap = abs(math.log(modulus_gpa / m.youngs_modulus_gpa))
            if best_gap is None or gap < best_gap:
                best, best_gap = m, gap
    if best is None:
        return None, 0
    return best, round(100 * math.exp(-best_gap / 0.3))