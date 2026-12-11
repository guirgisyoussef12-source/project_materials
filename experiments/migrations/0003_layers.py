from django.db import migrations

OLD = ["Aluminum", "Steel", "Copper", "Acrylic"]
LAYERS = ["Bare strip", "Tape", "Rubber", "Foam"]


def add_layers(apps, schema_editor):
    """Replace the old placeholder materials with the damping layers."""
    Material = apps.get_model("experiments", "Material")
    Material.objects.filter(name__in=OLD).delete()
    for name in LAYERS:
        Material.objects.get_or_create(name=name)


class Migration(migrations.Migration):
    dependencies = [("experiments", "0002_remove_prediction")]
    operations = [migrations.RunPython(add_layers, migrations.RunPython.noop)]
