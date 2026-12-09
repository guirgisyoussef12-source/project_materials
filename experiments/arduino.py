"""Get readings: from the real Arduino (serial port) or from a fake one."""
import random
import time

from django.conf import settings


def read_serial(seconds, port=None, baud=None):
    """Read lines like '12345,402' (millis,value) for `seconds` seconds.

    Returns a list of [time_seconds, value], with time starting at 0.
    """
    import serial  # pyserial; imported here so the app still runs without it

    port = port or settings.ARDUINO_PORT
    baud = baud or settings.ARDUINO_BAUD
    readings, t0 = [], None
    with serial.Serial(port, baud, timeout=1) as ser:
        ser.reset_input_buffer()
        started = time.monotonic()
        while time.monotonic() - started < seconds:
            line = ser.readline().decode("ascii", errors="ignore").strip()
            try:
                ms, value = line.split(",")
                ms, value = int(ms), float(value)
            except ValueError:
                continue  # half-line or startup text: skip it
            if t0 is None:
                t0 = ms
            readings.append([round((ms - t0) / 1000, 3), value])
    return readings


def simulate(seconds, delta, sample_rate=50, weight_at=3.0, noise=1.5, baseline=400):
    """Fake readings: flat, then a step of size `delta` when the weight is hung."""
    readings = []
    for i in range(int(seconds * sample_rate)):
        t = i / sample_rate
        step = 0.0 if t < weight_at else delta * (1 - 2.718281828 ** (-(t - weight_at) / 0.3))
        value = max(0.0, min(1023.0, baseline + step + random.gauss(0, noise)))
        readings.append([round(t, 3), round(value, 2)])
    return readings