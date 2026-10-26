from django.db import migrations

# (name, typical GPa, lowest GPa, highest GPa, note) - textbook values, edit them in the admin page.
MATERIALS = [
    ("Steel", 200, 190, 210, "Structural / carbon steel"),
    ("Copper", 117, 110, 130, ""),
    ("Brass", 100, 95, 110, ""),
    ("Aluminum", 69, 65, 73, "Common aluminum alloys"),
    ("Wood", 10, 5, 15, "Softwood / hardwood, loaded along the grain"),
    ("Acrylic", 3.2, 2.7, 3.5, "PMMA"),
    ("PVC", 3.0, 2.4, 4.1, "Rigid PVC"),
    ("ABS Plastic", 2.3, 1.8, 2.9, "Also typical of 3D-printed ABS"),
    ("Polypropylene", 1.5, 1.2, 1.8, ""),
]


def seed(apps, schema_editor):
    Material = apps.get_model("experiments", "Material")
    for name, typical, low, high, note in MATERIALS:
        material, _ = Material.objects.get_or_create(name=name, defaults={"description": note})
        if material.youngs_modulus_gpa is None:          # never overwrite your own edits
            material.youngs_modulus_gpa = typical
            material.modulus_min_gpa = low
            material.modulus_max_gpa = high
            material.save()


class Migration(migrations.Migration):

    dependencies = [("experiments", "0002_strain_gauge")]

    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
