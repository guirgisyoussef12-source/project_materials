/*
  Strain gauge reader: HX711 -> USB serial.

  Library: "HX711" by Bogdan Necula (Arduino IDE > Library Manager).

  Wiring (Arduino Uno):
    HX711 VCC -> 5V      HX711 GND -> GND
    HX711 DT  -> D3      HX711 SCK -> D2
    Strain gauge (350 ohm) as a QUARTER BRIDGE:
      the gauge + three fixed 350 ohm resistors make the 4 sides of the bridge.
      E+ / E- = bridge excitation, A+ / A- = bridge output  ->  HX711 E+, E-, A+, A-

  Output: one line per reading, "milliseconds,raw", at 115200 baud, e.g.  4210,-18523
  The dashboard reads these lines through the browser (Chrome / Edge) - close the
  Arduino IDE Serial Monitor first, because only one program can use the port.
*/
#include "HX711.h"

const int DOUT_PIN = 3;
const int SCK_PIN  = 2;

HX711 scale;

void setup() {
  Serial.begin(115200);
  scale.begin(DOUT_PIN, SCK_PIN, 128);   // channel A, gain 128 (the dashboard assumes 128)
  Serial.println("# strain_reader ready");
}

void loop() {
  if (scale.is_ready()) {
    long raw = scale.read();             // signed 24-bit value
    Serial.print(millis());
    Serial.print(',');
    Serial.println(raw);
  }
}
