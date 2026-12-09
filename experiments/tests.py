from django.test import TestCase

from .models import Experiment, Material, Result


class ModelTests(TestCase):
    """Tests for the models."""

    def test_experiment_with_result(self):
        """An experiment can have a result."""
        steel = Material.objects.create(name="Steel")
        exp = Experiment.objects.create(
            material=steel, duration=10, sample_rate=100,
            readings=[[0.0, 4.0], [0.01, 3.9]],
        )
        Result.objects.create(experiment=exp, peak_amplitude=4.0, decay_rate=0.12)
        self.assertEqual(exp.result.decay_rate, 0.12)
        self.assertEqual(steel.experiments.count(), 1)

    def test_unknown_material_allowed(self):
        """An experiment can be saved without a material."""
        exp = Experiment.objects.create(duration=5, sample_rate=50)
        self.assertIsNone(exp.material)


class ApiTests(TestCase):
    """Tests for the dashboard page and /api/experiments/."""

    def setUp(self):
        """Runs before each test: creates a material and a valid payload."""
        self.steel = Material.objects.create(name="Steel")
        self.payload = {
            "material": "Steel",
            "source": "simulation",
            "duration": 10,
            "sample_rate": 100,
            "readings": [[0.0, 4.0], [0.01, 3.9], [0.02, 3.7]],
            "metrics": {"peak": 4.0, "decay_rate": 0.12,
                        "damping_ratio": 0.004, "settling_time": 33.3},
            "predicted_material": "Steel",
            "confidence": 91,
        }

    def post(self, payload):
        """Helper: send the payload to the API as JSON."""
        import json
        return self.client.post("/api/experiments/", json.dumps(payload),
                                content_type="application/json")

    def test_dashboard_lists_materials_from_db(self):
        """The page shows the materials from the database."""
        response = self.client.get("/")
        self.assertContains(response, 'value="Steel"')

    def test_save_experiment(self):
        """A valid POST saves the experiment and its result."""
        response = self.post(self.payload)
        self.assertEqual(response.status_code, 201)
        exp = Experiment.objects.get()
        self.assertEqual(exp.material, self.steel)
        self.assertEqual(exp.result.decay_rate, 0.12)
        self.assertEqual(exp.result.predicted_material, self.steel)

    def test_save_unknown_material_and_nan_metrics(self):
        """No material and missing numbers are accepted."""
        self.payload["material"] = None
        self.payload["metrics"] = {"peak": 1.0, "decay_rate": None}
        response = self.post(self.payload)
        self.assertEqual(response.status_code, 201)
        self.assertIsNone(Experiment.objects.get().material)

    def test_invalid_payload_rejected(self):
        """Bad data gets a 400 error and nothing is saved."""
        response = self.post({"duration": 5})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Experiment.objects.count(), 0)

    def test_list_history(self):
        """GET returns the saved experiments."""
        self.post(self.payload)
        data = self.client.get("/api/experiments/").json()
        self.assertEqual(data["total"], 1)
        self.assertEqual(data["experiments"][0]["material"], "Steel")

class StrainGaugeTests(TestCase):
    """Tests for the strain-gauge math and /api/measure/."""

    def setUp(self):
        """Materials with known Young's modulus (GPa)."""
        for name, e in [("Aluminum", 69), ("Steel", 200), ("Copper", 117), ("Acrylic", 3)]:
            Material.objects.create(name=name, youngs_modulus_gpa=e)

    def post(self, **body):
        import json
        body.setdefault("source", "simulation")
        return self.client.post("/api/measure/", json.dumps(body), content_type="application/json")

    def test_delta_and_modulus_math(self):
        from . import analysis
        readings = [[i / 10, 400 if i < 30 else 480] for i in range(100)]
        _, _, delta = analysis.compute_delta(readings)
        self.assertAlmostEqual(delta, 80)
        # Half the reading change under the same weight = twice the stiffness.
        self.assertAlmostEqual(analysis.estimate_modulus(40, 100, 80, 100, 69), 138)

    def test_reference_then_unknown_steel(self):
        al = self.post(material="Aluminum", weight_g=100, is_reference=True)
        self.assertEqual(al.status_code, 201)
        res = self.post(material="Steel", weight_g=100)
        self.assertEqual(res.status_code, 201)
        body = res.json()
        self.assertEqual(body["predicted_material"], "Steel")
        self.assertAlmostEqual(body["youngs_modulus_gpa"], 200, delta=30)

    def test_no_reference_yet(self):
        body = self.post(material="Steel", weight_g=100).json()
        self.assertTrue(body["needs_reference"])
        self.assertIsNone(body["youngs_modulus_gpa"])

    def test_bad_input_and_missing_port(self):
        self.assertEqual(self.post(duration=10).status_code, 400)  # no weight_g
        res = self.post(source="hardware", weight_g=100)  # no Arduino here
        self.assertEqual(res.status_code, 503)