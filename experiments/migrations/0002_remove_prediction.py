from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [("experiments", "0001_initial")]
    operations = [
        migrations.RemoveField(model_name="result", name="predicted_material"),
        migrations.RemoveField(model_name="result", name="confidence"),
    ]
