import json

from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_http_methods

from .analysis import AnalysisError, analyze
from .models import Experiment, Material, Result


def serialize_experiment(exp):
    """Convert one Experiment into a dict that can be sent as JSON."""
    result = getattr(exp, "result", None)
    return {
        "id": exp.code,
        "material": exp.material.name if exp.material else "Unknown",
        "source": exp.source,
        "steps": len(exp.readings or []),
        "modulus": result.youngs_modulus_gpa if result else None,
        "r_squared": result.r_squared if result else None,
        "result": (
            result.predicted_material.name
            if result and result.predicted_material else "No match"
        ),
        "confidence": (
            result.confidence if result and result.predicted_material else None
        ),
        "created_at": exp.created_at.isoformat(),
    }


def _parse_payload(request):
    """Read and validate the JSON sent by the browser. Raises ValueError on bad input."""
    try:
        data = json.loads(request.body)
        geometry = {
            "width_mm": float(data["width_mm"]),
            "thickness_mm": float(data["thickness_mm"]),
            "arm_length_mm": float(data["arm_length_mm"]),
        }
        points = data["points"]
        if not isinstance(points, list) or not points:
            raise ValueError("points must be a non-empty list")
    except (ValueError, KeyError, TypeError) as exc:
        raise ValueError(f"Invalid payload: {exc}")
    return data, geometry, points


@ensure_csrf_cookie  # sends the CSRF cookie the JavaScript needs for POST
def dashboard(request):
    """Show the dashboard page."""
    materials = list(Material.objects.all())
    return render(request, "experiments/dashboard.html", {
        "materials": materials,
        # The simulator needs each material's modulus.
        "materials_json": [
            {"name": m.name, "modulus_gpa": m.youngs_modulus_gpa} for m in materials
        ],
    })


@require_http_methods(["POST"])
def analyze_api(request):
    """Fit Young's modulus and guess the material, without saving anything."""
    try:
        _, geometry, points = _parse_payload(request)
        result = analyze(points, **geometry)
    except (ValueError, AnalysisError) as exc:
        return JsonResponse({"error": str(exc)}, status=400)
    return JsonResponse(result)


@require_http_methods(["GET", "POST"])
def experiments_api(request):
    """GET: list saved experiments. POST: analyse and save a new one."""
    if request.method == "GET":
        qs = (Experiment.objects
              .select_related("material", "result__predicted_material")[:50])
        return JsonResponse({
            "total": Experiment.objects.count(),
            "experiments": [serialize_experiment(e) for e in qs],
        })

    try:
        data, geometry, points = _parse_payload(request)
        analysis = analyze(points, **geometry)
        gauge_factor = float(data.get("gauge_factor", 2.0))
    except (ValueError, AnalysisError) as exc:
        return JsonResponse({"error": str(exc)}, status=400)

    material = None
    if data.get("material"):
        material = Material.objects.filter(name=data["material"]).first()

    source = data.get("source", "simulation")
    if source not in dict(Experiment.SOURCE_CHOICES):
        source = "simulation"

    prediction = analysis["prediction"]
    predicted = (
        Material.objects.filter(name=prediction["name"]).first()
        if prediction["name"] else None
    )

    exp = Experiment.objects.create(
        material=material, source=source, gauge_factor=gauge_factor,
        readings=[[float(p[0]), float(p[1])] for p in points], **geometry,
    )
    Result.objects.create(
        experiment=exp,
        youngs_modulus_gpa=analysis["modulus_gpa"],
        modulus_error_gpa=analysis["modulus_error_gpa"],
        r_squared=analysis["r_squared"],
        max_stress_mpa=analysis["max_stress_mpa"],
        max_strain_ue=analysis["max_strain_ue"],
        predicted_material=predicted,
        confidence=prediction["confidence"],
    )
    exp.refresh_from_db()
    return JsonResponse(serialize_experiment(exp), status=201)
