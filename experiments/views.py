import json

from django.db.models import Avg, Count
from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_http_methods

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
        "damping": result.damping_ratio if result else None,
        "frequency": result.frequency if result else None,
        "source": exp.source,
        "duration": exp.duration,
        "peak": result.peak_amplitude if result else None,
        "decay": result.decay_rate if result else None,
        "created_at": exp.created_at.isoformat(),
    }


def compare_layers():
    """Average damping ratio per layer, kept separate for each source."""
    rows = (Result.objects
            .filter(experiment__material__isnull=False, damping_ratio__isnull=False)
            .values("experiment__source", "experiment__material__name")
            .annotate(average=Avg("damping_ratio"), tests=Count("id"))
            .order_by("-average"))
    comparison = {}
    for row in rows:
        comparison.setdefault(row["experiment__source"], []).append({
            "layer": row["experiment__material__name"],
            "damping_ratio": row["average"],
            "tests": row["tests"],
        })
    return comparison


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
              .select_related("material", "result")[:50])
        return JsonResponse({
            "total": Experiment.objects.count(),
            "comparison": compare_layers(),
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
    )
    exp.refresh_from_db()
    return JsonResponse(serialize_experiment(exp), status=201)