// Shortcut: $("id") returns the HTML element with that id.
const $ = (id) => document.getElementById(id);

let chart;
let timer = null;
let running = false;
let elapsed = 0;
let readings = [];
let history = [];
let totalTests = 0;
let startTime = 0;
let source = "simulation";
let duration = 10;
let port = null;        // Arduino serial port
let reader = null;
let deviceStart = null; // first Arduino timestamp of the test
const SAMPLE_RATE = 200;

// Create the empty chart (Chart.js).
function initializeChart() {
    const ctx = $("vibration-chart").getContext("2d");

    chart = new Chart(ctx, {
        type: "line",
        data: {
            labels: [],
            datasets: [{
                label: "Sensor reading",
                data: [],
                borderColor: "#6258e8",
                backgroundColor: "rgba(98,88,232,0.08)",
                borderWidth: 2,
                pointRadius: 0,
                fill: true,
                tension: 0.15
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { intersect: false, mode: "index" },
            plugins: {
                legend: { display: false },
                tooltip: { displayColors: false }
            },
            scales: {
                x: {
                    title: { display: true, text: "Time (seconds)" },
                    ticks: { maxTicksLimit: 8, maxRotation: 0 },
                    grid: { color: "#f0f2f8" }
                },
                y: {
                    title: { display: true, text: "Strain signal (ADC units)" },
                    grid: { color: "#f0f2f8" }
                }
            }
        }
    });
}

// Update the status card and the badge above the chart.
function setStatus(status, detail) {
    $("test-status").textContent = status;
    $("status-detail").textContent = detail;
    $("chart-badge").textContent =
        status === "Running" ? "● RUNNING" :
        status === "Completed" ? "● COMPLETED" :
        status === "Stopped" ? "● STOPPED" : "● READY";
}

// Open the Arduino USB port (works in Chrome and Edge only).
async function connectArduino() {
    if (!("serial" in navigator)) {
        alert("Use Chrome or Edge to connect the Arduino.");
        return;
    }
    try {
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });
    } catch (error) {
        port = null;
        alert("Could not open the port. Close the Arduino Serial Monitor and try again.");
        return;
    }
    source = "hardware";
    showMode();
    readSerial();
}

// Keep reading lines like "123456,512" from the Arduino.
async function readSerial() {
    const decoder = new TextDecoder();
    let buffer = "";
    reader = port.readable.getReader();
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop(); // the last line may be incomplete
            lines.forEach(handleLine);
        }
    } catch (error) {
        console.error(error);
    }
    // Reaching here means the Arduino was unplugged.
    if (running) finishTest("Stopped");
    port = null;
    source = "simulation";
    showMode();
}

function handleLine(line) {
    const match = line.trim().match(/^(\d+),(\d+)$/);
    if (!match || !running || source !== "hardware") return;
    if (deviceStart === null) deviceStart = Number(match[1]);
    const time = (Number(match[1]) - deviceStart) / 1e6;
    if (time >= 0 && time < duration) readings.push({ time, value: Number(match[2]) });
}

// Show whether the readings are real or simulated.
function showMode() {
    const real = source === "hardware";
    $("mode-text").textContent = real ? "ARDUINO" : "SIMULATION";
    $("sensor-title").textContent = real ? "Hardware mode" : "Simulation mode";
    $("sensor-detail").textContent = real ? "Arduino connected" : "Hardware not connected";
    $("demo-notice").textContent = real
        ? "Real readings. Press Start, wait 1 second, then pluck the strip."
        : "Demo mode: readings are simulated, not from physical hardware.";
    $("connect-btn").disabled = real;
    loadHistory();
}

function setControls(isRunning) {
    $("start-btn").disabled = isRunning;
    $("stop-btn").disabled = !isRunning;
    $("material-select").disabled = isRunning;
    $("duration-select").disabled = isRunning;
    $("connect-btn").disabled = isRunning || source === "hardware";
}

function clearResults() {
    chart.data.labels = [];
    chart.data.datasets[0].data = [];
    chart.update("none");
    $("peak-value").textContent = "0.0";
    $("decay-value").textContent = "—";
    $("elapsed-time").textContent = "0.00 s";
    $("data-points").textContent = "0";
    $("damping-ratio").textContent = "—";
    $("frequency-value").textContent = "—";
    $("settling-time").textContent = "—";
    $("interpretation").querySelector("p").textContent =
        "Press Start, wait 1 second, then pluck the end of the strip.";
}

function startTest() {
    if (running) return;
    clearResults();
    duration = Number($("duration-select").value);
    elapsed = 0;
    readings = [];
    deviceStart = null;
    running = true;
    startTime = performance.now();
    $("chart-empty").classList.add("hidden");
    setControls(true);
    setStatus("Running", source === "hardware" ? "Pluck the strip now" : "Simulating");
    if (source === "simulation") simulate();
    timer = setInterval(update, 100);
}

// Fake pluck at t = 1 s. Illustrative numbers only, not measurements.
function simulate() {
    const decays = { "Bare strip": 0.4, "Tape": 0.8, "Rubber": 1.6, "Foam": 1.1 };
    const decay = decays[$("material-select").value] || 0.5;
    const all = [];
    for (let i = 0; i < duration * SAMPLE_RATE; i++) {
        const time = i / SAMPLE_RATE;
        const t = time - 1;
        const wave = t < 0 ? 0 : 150 * Math.exp(-decay * t) * Math.cos(2 * Math.PI * 8 * t);
        all.push({ time, value: Math.round(512 + wave + Math.random() * 2 - 1) });
    }
    simulated = all;
}
let simulated = [];

// Runs 10 times per second while a test is running.
function update() {
    elapsed = Math.min((performance.now() - startTime) / 1000, duration);
    if (source === "simulation") readings = simulated.filter(r => r.time <= elapsed);
    drawChart();
    if (elapsed >= duration) finishTest("Completed");
}

function drawChart() {
    const shown = source === "hardware" ? cleanSignal(readings) : readings;
    chart.data.labels = shown.map(r => r.time.toFixed(2));
    chart.data.datasets[0].data = shown.map(r => r.value);
    chart.update("none");
    $("elapsed-time").textContent = `${elapsed.toFixed(2)} s`;
    $("data-points").textContent = readings.length;
}

function finishTest(status = "Completed") {
    if (!running) return;
    running = false;
    clearInterval(timer);
    timer = null;
    setControls(false);
    setStatus(status, status === "Completed" ? "Test finished" : "Stopped, saved");
    if (status !== "Completed") {
        // Stopped early: still keep whatever was recorded.
        if (readings.length) saveHistory({});
        return;
    }

    const message = $("interpretation").querySelector("p");
    if (!readings.length) {
        message.textContent = "No data arrived. Check the Arduino sketch and wiring.";
        return;
    }
    // Hardware readings contain mains hum, so smooth them before analysis.
    const metrics = analyzeSignal(source === "hardware" ? cleanSignal(readings) : readings);
    if (!metrics) {
        message.textContent = "No clear vibration found, so the numbers are empty. The raw readings were saved anyway.";
        saveHistory({});
        return;
    }
    $("peak-value").textContent = metrics.peak.toFixed(1);
    $("decay-value").textContent = metrics.decayRate.toFixed(3);
    $("damping-ratio").textContent = metrics.zeta.toFixed(4);
    $("frequency-value").textContent = metrics.frequency.toFixed(2);
    $("settling-time").textContent = metrics.settlingTime.toFixed(2);

    // 0 or 1023 means the signal was cut off at the Arduino's limit.
    const clipped = source === "hardware" &&
        readings.some(r => r.value <= 0 || r.value >= 1023);
    message.textContent = clipped
        ? "Warning: the signal hit the limit (0 or 1023). Pluck softer or adjust the blue screw."
        : "A higher damping ratio means the vibration stops faster.";

    saveHistory(metrics);
}

// Read Django's CSRF token from the cookie (needed for POST).
function getCsrfToken() {
    const match = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
}

// Send the experiment to the server to be saved.
async function saveHistory(metrics) {
    const payload = {
        material: $("material-select").value,
        source,
        duration: Number(elapsed.toFixed(3)),
        sample_rate: SAMPLE_RATE,
        readings: readings.map(r => [Number(r.time.toFixed(4)), r.value]),
        metrics: {
            peak: metrics.peak,
            decay_rate: metrics.decayRate,
            damping_ratio: metrics.zeta,
            frequency: metrics.frequency,
            settling_time: metrics.settlingTime
        }
    };

    try {
        const response = await fetch("/api/experiments/", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-CSRFToken": getCsrfToken()
            },
            body: JSON.stringify(payload)
        });
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        await loadHistory();
    } catch (error) {
        console.error("Could not save experiment:", error);
        alert("The experiment could not be saved to the database.");
    }
}

// Get the saved experiments from the server and show them.
async function loadHistory() {
    try {
        const response = await fetch("/api/experiments/");
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        const data = await response.json();
        history = data.experiments.map(e => ({
            id: e.id,
            material: e.material,
            duration: Number(e.duration).toFixed(2),
            peak: e.peak == null ? "N/A" : Number(e.peak).toFixed(2),
            decay: e.decay == null ? "N/A" : Number(e.decay).toFixed(3),
            damping: e.damping == null ? "N/A" : Number(e.damping).toFixed(4),
            frequency: e.frequency == null ? "N/A" : Number(e.frequency).toFixed(2),
            source: e.source
        }));
        totalTests = data.total;
        renderHistory();
        renderComparison(data.comparison[source] || []);
    } catch (error) {
        console.error("Could not load history:", error);
    }
}

// Rank the layers by average damping ratio (current mode only).
function renderComparison(rows) {
    const list = $("comparison-list");
    list.replaceChildren();
    if (!rows.length) {
        list.textContent = "Run tests to compare the layers.";
        return;
    }
    rows.forEach((row, i) => {
        const line = document.createElement("p");
        line.textContent = `${i + 1}. ${row.layer}: ${row.damping_ratio.toFixed(4)} (${row.tests} tests)`;
        list.appendChild(line);
    });
}

// Draw the history table.
function renderHistory() {
    $("total-tests").textContent = totalTests;
    if (!history.length) return;

    const body = $("history-body");
    body.replaceChildren();
    history.forEach(item => {
        const row = document.createElement("tr");
        [item.id, item.material, item.source, `${item.frequency} Hz`,
            item.decay, item.damping].forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        });
        body.appendChild(row);
    });
}

function resetTest() {
    running = false;
    clearInterval(timer);
    readings = [];
    clearResults();
    setControls(false);
    $("chart-empty").classList.remove("hidden");
    setStatus("Ready", "Waiting for a test");
}

// Download the history as a CSV file.
function exportCSV() {
    if (!history.length) {
        alert("Run at least one test before exporting.");
        return;
    }
    const columns = ["Test ID", "Layer", "Source", "Frequency (Hz)",
        "Decay Rate (1/s)", "Damping Ratio"];
    const escapeCSV = value => `"${String(value).replace(/"/g, '""')}"`;
    const rows = history.map(i =>
        [i.id, i.material, i.source, i.frequency, i.decay, i.damping]);
    const csv = [columns, ...rows]
        .map(row => row.map(escapeCSV).join(","))
        .join("\r\n");
    const url = URL.createObjectURL(
        new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "vibration-experiments.csv";
    link.click();
    URL.revokeObjectURL(url);
}

// When the page loads: create the chart and connect the buttons.
document.addEventListener("DOMContentLoaded", () => {
    initializeChart();

    $("current-date").textContent = new Date().toLocaleDateString(
        "en-GB", { day: "2-digit", month: "short", year: "numeric" }
    ).toUpperCase();

    loadHistory();

    $("connect-btn").addEventListener("click", connectArduino);
    $("start-btn").addEventListener("click", startTest);
    $("stop-btn").addEventListener("click", () => finishTest("Stopped"));
    $("reset-btn").addEventListener("click", resetTest);
    $("export-btn").addEventListener("click", exportCSV);
});