# VibraLab - damping layer tester

A metal strip with a strain gauge is plucked. The website draws the vibration and
calculates how fast each layer (tape, rubber, foam) stops it.

## Wiring
Module VCC -> 5V, GND -> GND, OUT -> A0

## Run
1. Upload `arduino/strain_reader/strain_reader.ino`, then close the Serial Monitor.
2. `pip install -r requirements.txt`
3. `python manage.py migrate`
4. `python manage.py runserver`
5. Open http://127.0.0.1:8000 in Chrome or Edge and press **Connect Arduino**.
6. Choose the layer, press **Start**, wait 1 second, pluck the strip.

Without an Arduino the page runs in simulation mode (made-up numbers).
