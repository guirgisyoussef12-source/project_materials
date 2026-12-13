// Average every N readings. Mains hum (50 Hz) repeats every 4 readings at
// 200 readings/second, so a 4-point average removes most of it.
function smoothSignal(samples, size = 4) {
    const out = [];
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
        sum += samples[i].value;
        if (i >= size) sum -= samples[i - size].value;
        if (i >= size - 1) out.push({ time: samples[i].time, value: sum / size });
    }
    return out;
}

// Replace each reading by the middle value of itself and its 4 neighbours.
// This removes single-reading spikes without blurring the real vibration.
function medianFilter(samples, size = 5) {
    const half = Math.floor(size / 2);
    const out = [];
    for (let i = half; i < samples.length - half; i++) {
        const window = samples.slice(i - half, i + half + 1).map(s => s.value).sort((a, b) => a - b);
        out.push({ time: samples[i].time, value: window[half] });
    }
    return out;
}

// Spike removal first, then the 4-point average for the 50 Hz hum.
function cleanSignal(samples) {
    return smoothSignal(medianFilter(samples));
}

// Damping analysis. No page code here, so it can be tested on its own.
// samples: list of {time (seconds), value}
function analyzeSignal(samples) {
    if (samples.length < 50) return null;

    const average = list => list.reduce((a, b) => a + b, 0) / list.length;

    // The "rest" value of the sensor: middle value of the last quarter.
    const tail = samples.slice(-Math.floor(samples.length / 4))
        .map(s => s.value).sort((a, b) => a - b);
    const baseline = tail[Math.floor(tail.length / 2)];

    // Noise: how much the reading moves before you pluck the strip.
    const quiet = samples.filter(s => s.time - samples[0].time < 0.5).map(s => s.value);
    const quietMean = average(quiet);
    const noise = Math.sqrt(average(quiet.map(v => (v - quietMean) ** 2)));
    const threshold = Math.max(3 * noise, 2);

    // One peak for each half swing (above rest, then below rest, ...).
    // The threshold stops small noise from being counted as a swing.
    const peaks = [];
    let side = 0;
    let best = null;
    for (const s of samples) {
        const y = s.value - baseline;
        if (Math.abs(y) < threshold) continue;
        if (Math.sign(y) !== side) {
            if (best) peaks.push(best);
            side = Math.sign(y);
            best = null;
        }
        if (!best || Math.abs(y) > best.size) best = { time: s.time, size: Math.abs(y) };
    }
    if (best) peaks.push(best);
    if (!peaks.length) return null;

    // Start from the biggest swing (the pluck).
    const start = peaks.reduce((m, p, i) => (p.size > peaks[m].size ? i : m), 0);
    const used = [peaks[start]];
    for (let i = start + 1; i < peaks.length; i++) {
        // A long gap means the vibration already stopped.
        if (peaks[i].time - used[used.length - 1].time > 0.5) break;
        used.push(peaks[i]);
    }
    if (used.length < 5) return null;

    // Fit a straight line to ln(peak) against time. Its slope is -decay.
    const xs = used.map(p => p.time);
    const ys = used.map(p => Math.log(p.size));
    const meanX = average(xs);
    const meanY = average(ys);
    const top = xs.reduce((sum, x, i) => sum + (x - meanX) * (ys[i] - meanY), 0);
    const bottom = xs.reduce((sum, x) => sum + (x - meanX) ** 2, 0);
    const decayRate = -top / bottom;
    if (!Number.isFinite(decayRate) || decayRate <= 0) return null;

    // Measured frequency: two peaks make one full cycle.
    // Only the first big swings are used, small ones are easy to miss.
    const first = used.slice(0, 10);
    const frequency = (first.length - 1) / (2 * (first[first.length - 1].time - first[0].time));
    const omega = 2 * Math.PI * frequency;
    const zeta = decayRate / Math.sqrt(omega ** 2 + decayRate ** 2);

    return {
        peak: used[0].size,
        decayRate,
        frequency,
        zeta,
        settlingTime: 4 / decayRate
    };
}

if (typeof module !== "undefined") module.exports = { analyzeSignal, smoothSignal, medianFilter, cleanSignal };
