from django.db import models


class Material(models.Model):
    """A reference material (Aluminum, Steel, ...). Its Young's modulus is what we compare against."""

    name = models.CharField(max_length=100, unique=True)
    description = models.TextField(blank=True)
    youngs_modulus_gpa = models.FloatField(
        null=True, blank=True, help_text="Typical Young's modulus (GPa)"
    )
    modulus_min_gpa = models.FloatField(
        null=True, blank=True, help_text="Lowest realistic value (GPa)"
    )
    modulus_max_gpa = models.FloatField(
        null=True, blank=True, help_text="Highest realistic value (GPa)"
    )

    class Meta:
        ordering = ["name"]

    def __str__(self):
        """Name shown in the admin page."""
        return self.name


class Experiment(models.Model):
    """One test: a beam loaded step by step, with the strain measured at each step."""

    SOURCE_CHOICES = [
        ("simulation", "Simulation"),
        ("hardware", "Hardware (Arduino)"),
    ]

    # Null = "Unknown material" (the one we want the system to predict).
    material = models.ForeignKey(
        Material, null=True, blank=True,
        on_delete=models.SET_NULL, related_name="experiments",
    )
    source = models.CharField(max_length=20, choices=SOURCE_CHOICES, default="simulation")
    created_at = models.DateTimeField(auto_now_add=True)

    # Beam geometry (cantilever, load at the free end, gauge on the top face).
    width_mm = models.FloatField(default=25.0, help_text="Beam width b (mm)")
    thickness_mm = models.FloatField(default=3.0, help_text="Beam thickness h (mm)")
    arm_length_mm = models.FloatField(
        default=150.0, help_text="Distance from the load to the strain gauge L (mm)"
    )
    gauge_factor = models.FloatField(default=2.0)

    # List of [load_newtons, strain_microstrain] pairs, one per load step.
    readings = models.JSONField(default=list)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["-created_at"]

    @property
    def code(self):
        """Short ID like VT-007, built from the database id."""
        return f"VT-{self.pk:03d}"

    def __str__(self):
        """Text shown in the admin page."""
        return f"{self.code} - {self.material or 'Unknown'}"


class Result(models.Model):
    """Numbers calculated from one experiment. Empty (null) if they could not be calculated."""

    experiment = models.OneToOneField(
        Experiment, on_delete=models.CASCADE, related_name="result"
    )
    youngs_modulus_gpa = models.FloatField(null=True, blank=True)
    modulus_error_gpa = models.FloatField(null=True, blank=True, help_text="Standard error")
    r_squared = models.FloatField(null=True, blank=True)
    max_stress_mpa = models.FloatField(null=True, blank=True)
    max_strain_ue = models.FloatField(null=True, blank=True)
    predicted_material = models.ForeignKey(
        Material, null=True, blank=True,
        on_delete=models.SET_NULL, related_name="+",
    )
    confidence = models.FloatField(null=True, blank=True, help_text="0-100")

    def __str__(self):
        """Text shown in the admin page."""
        return f"Result for {self.experiment}"
