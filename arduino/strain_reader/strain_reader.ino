// Strain gauge module: VCC -> 5V, GND -> GND, OUT -> A0
// Sends "time_in_microseconds,reading" 200 times per second.
const unsigned long PERIOD_US = 5000;
unsigned long nextSample = 0;

void setup() {
  Serial.begin(115200);
  nextSample = micros();
}

void loop() {
  if ((long)(micros() - nextSample) >= 0) {
    nextSample += PERIOD_US;
    Serial.print(micros());
    Serial.print(',');
    Serial.println(analogRead(A0));
  }
}
