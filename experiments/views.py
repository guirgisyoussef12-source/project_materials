import json

from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_http_methods

from . import analysis, arduino
from .models import Experiment, Material, Result


def _num(value):
    """Return a float, or None for missing / NaN / non-numeric values."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number else None


def serialize_experiment(exp):
    """Convert one Experiment into a dict that can be sent as JSON."""
    result = getattr(exp, "result", None)
    return {
        "id": exp.code,
        "material": exp.material.name if exp.material else "Unknown",
        "source": exp.source,
        "duration": exp.duration,
        "peak": result.peak_amplitude if result else None,
        "decay": result.decay_rate if result else None,
        "weight_g": exp.weight_g,
        "delta": result.delta if result else None,
        "modulus": result.youngs_modulus_gpa if result else None,
        "is_reference": exp.is_reference,
        "result": (
            result.predicted_material.name
            if result and result.predicted_material else "Unavailable"
        ),
        "created_at": exp.created_at.isoformat(),
    }


@ensure_csrf_cookie  # sends the CSRF cookie the JavaScript needs for POST
def dashboard(request):
    """Show the dashboard page."""
    return render(request, "experiments/dashboard.html", {
        "materials": Material.objects.all(),
    })


@require_http_methods(["GET", "POST"])
def experiments_api(request):
    """GET: list saved experiments. POST: save a new one."""
    if request.method == "GET":
        qs = (Experiment.objects
              .select_related("material", "result__predicted_material")[:50])
        return JsonResponse({
            "total": Experiment.objects.count(),
            "experiments": [serialize_experiment(e) for e in qs],
        })

    # POST: check the data sent by the browser
    try:
        data = json.loads(request.body)
        duration = float(data["duration"])
        sample_rate = int(data["sample_rate"])
        readings = data["readings"]
        if not isinstance(readings, list) or not readings:
            raise ValueError("readings must be a non-empty list")
    except (ValueError, KeyError, TypeError) as exc:
        return JsonResponse({"error": f"Invalid payload: {exc}"}, status=400)

    material = None
    if data.get("material"):
        material = Material.objects.filter(name=data["material"]).first()

    source = data.get("source", "simulation")
    if source not in dict(Experiment.SOURCE_CHOICES):
        source = "simulation"

    metrics = data.get("metrics") or {}
    predicted = None
    if data.get("predicted_material"):
        predicted = Material.objects.filter(name=data["predicted_material"]).first()

    # Save the experiment, then its result
    exp = Experiment.objects.create(
        material=material, source=source, duration=duration,
        sample_rate=sample_rate, readings=readings,
    )
    Result.objects.create(
        experiment=exp,
        peak_amplitude=_num(metrics.get("peak")) or 0.0,
        decay_rate=_num(metrics.get("decay_rate")),
        damping_ratio=_num(metrics.get("damping_ratio")),
        frequency=_num(metrics.get("frequency")),
        settling_time=_num(metrics.get("settling_time")),
        predicted_material=predicted,
        confidence=_num(data.get("confidence")),
    )
    exp.refresh_from_db()
    return JsonResponse(serialize_experiment(exp), status=201)


@require_http_methods(["POST"])
def measure_api(request):
    """Run one strain-gauge test: read the sensor, calculate E, guess the material, save.

    JSON body: {"source": "hardware" | "simulation", "duration": 10, "weight_g": 100,
                "material": "Aluminum" or null, "is_reference": false}
    """
    try:
        data = json.loads(request.body or b"{}")
        duration = float(data.get("duration", 10))
        weight_g = float(data["weight_g"])
        if not 4 <= duration <= 60 or weight_g <= 0:
            raise ValueError("duration must be 4-60 s and weight_g must be positive")
    except (ValueError, KeyError, TypeError) as exc:
        return JsonResponse({"error": f"Invalid payload: {exc}"}, status=400)

    material = None
    if data.get("material"):
        material = Material.objects.filter(name=data["material"]).first()
    is_reference = bool(data.get("is_reference"))
    if is_reference and not (material and material.youngs_modulus_gpa):
        return JsonResponse(
            {"error": "A reference test needs a material with a known Young's modulus."},
            status=400,
        )

    source = data.get("source", "hardware")
    try:
        if source == "hardware":
            readings = arduino.read_serial(duration)
        else:
            source = "simulation"
            true_e = (material.youngs_modulus_gpa if material and material.youngs_modulus_gpa else 100)
            readings = arduino.simulate(duration, delta=60 * 69 / true_e * weight_g / 100)
    except Exception as exc:  # no port, wrong port, cable unplugged...
        return JsonResponse({"error": f"Could not read the Arduino: {exc}"}, status=503)

    found = analysis.compute_delta(readings)
    if found is None:
        return JsonResponse({"error": "Not enough readings came from the sensor."}, status=422)
    baseline, final, delta = found

    # The reference = the newest reference test of a material with a known E.
    modulus = predicted = confidence = None
    ref = (Experiment.objects.filter(is_reference=True, result__delta__isnull=False)
           .select_related("material", "result").first())
    if not is_reference and ref:
        modulus = analysis.estimate_modulus(
            delta, weight_g, ref.result.delta, ref.weight_g, ref.material.youngs_modulus_gpa
        )
        if modulus:
            predicted, confidence = analysis.closest_material(
                modulus, Material.objects.exclude(youngs_modulus_gpa__isnull=True)
            )

    exp = Experiment.objects.create(
        material=material, source=source, duration=duration,
        sample_rate=round(len(readings) / duration), readings=readings,
        weight_g=weight_g, is_reference=is_reference,
    )
    Result.objects.create(
        experiment=exp, peak_amplitude=max(abs(v) for _, v in readings),
        delta=delta, youngs_modulus_gpa=modulus,
        predicted_material=predicted, confidence=confidence,
    )
    return JsonResponse({
        "id": exp.code, "baseline": baseline, "final": final, "delta": delta,
        "youngs_modulus_gpa": modulus,
        "predicted_material": predicted.name if predicted else None,
        "confidence": confidence,
        "needs_reference": not is_reference and ref is None,
        "readings": readings,
    }, status=201)