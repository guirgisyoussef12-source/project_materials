// Shortcut: $("id") returns the HTML element with that id.
const $ = (id) => document.getElementById(id);

const MATERIALS = JSON.parse($("materials-data").textContent);   // [{name, modulus_gpa}]
const GRAVITY = 9.81;            // m/s², to convert grams to newtons
const WINDOW_SECONDS = 15;       // how much history the live chart shows
const HX711_GAIN = 128;          // must match the Arduino sketch

let liveChart, fitChart;
let source = null;               // "hardware" | "simulation" | null (what is feeding the live chart)
let startTime = 0;               // performance.now() when the current source started
let samples = [];                // live samples: {x: seconds, y: microstrain, raw}
let totalSamples = 0;
let steps = [];                  // recorded load steps: {grams, load, strain, sd, n}
let stepsSource = "simulation";  // where the recorded steps came from
let lastAnalysis = null;         // last answer from /api/analyze/
let analysisCounter = 0;         // ignores out-of-date answers from the server
let saved = false;
let history = [];
let totalTests = 0;
let calibEdited = false;

// Hardware (Web Serial) state
let port = null, reader = null, portClosed = null, zeroRaw = null;

// Simulator state
let simTimer = null, simMaterial = null;

// ---------- small helpers ----------

const num = (id) => Number($(id).value);

function geometry() {
    return {
        width_mm: num("width-input"),
        thickness_mm: num("thickness-input"),
        arm_length_mm: num("arm-input"),
    };
}

// Bending stress at the gauge of a cantilever: σ = 6·F·L / (b·h²)   [N, mm -> MPa]
function stressMPa(loadN) {
    const g = geometry();
    return 6 * loadN * g.arm_length_mm / (g.width_mm * g.thickness_mm ** 2);
}

// HX711 counts for 1 µε with a quarter bridge: 2^22 · gain · GF / 1e6  (theoretical value)
function theoreticalCounts() {
    return (2 ** 22) * HX711_GAIN * num("gf-input") / 1e6;
}

function gaussian() {
    return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
}

function mean(values) { return values.reduce((a, b) => a + b, 0) / values.length; }

function sd(values) {
    if (values.length < 2) return 0;
    const m = mean(values);
    return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1));
}

// ---------- charts ----------

function initializeCharts() {
    liveChart = new Chart($("live-chart").getContext("2d"), {
        type: "line",
        data: {
            datasets: [{
                label: "Strain",
                data: [],
                borderColor: "#6258e8",
                backgroundColor: "rgba(98,88,232,0.08)",
                borderWidth: 2,
                pointRadius: 0,
                fill: true,
                tension: 0.1,
            }],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            parsing: false,
            normalized: true,
            interaction: { intersect: false, mode: "nearest", axis: "x" },
            plugins: { legend: { display: false }, tooltip: { displayColors: false } },
            scales: {
                x: {
                    type: "linear",
                    min: 0,
                    max: WINDOW_SECONDS,
                    title: { display: true, text: "Time (seconds)" },
                    ticks: { maxTicksLimit: 8, maxRotation: 0 },
                    grid: { color: "#f0f2f8" },
                },
                y: {
                    title: { display: true, text: "Strain (µε)" },
                    grid: { color: "#f0f2f8" },
                },
            },
        },
    });

    fitChart = new Chart($("fit-chart").getContext("2d"), {
        type: "scatter",
        data: {
            datasets: [
                {
                    label: "Measured steps",
                    data: [],
                    backgroundColor: "#6258e8",
                    borderColor: "#6258e8",
                    pointRadius: 5,
                    pointHoverRadius: 7,
                },
                {
                    label: "Linear fit",
                    data: [],
                    showLine: true,
                    borderColor: "#159b72",
                    borderDash: [6, 4],
                    borderWidth: 2,
                    pointRadius: 0,
                    pointHoverRadius: 0,
                },
            ],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    displayColors: false,
                    callbacks: {
                        label: (c) => `${c.parsed.x.toFixed(1)} µε, ${c.parsed.y.toFixed(2)} MPa`,
                    },
                },
            },
            scales: {
                x: {
                    title: { display: true, text: "Strain ε (µε)" },
                    beginAtZero: true,
                    grid: { color: "#f0f2f8" },
                },
                y: {
                    title: { display: true, text: "Stress σ (MPa)" },
                    beginAtZero: true,
                    grid: { color: "#f0f2f8" },
                },
            },
        },
    });
}

// Redraw the live chart (called 10 times per second, so 80 Hz data never floods the browser).
function drawLive() {
    const now = samples.length ? samples[samples.length - 1].x : 0;
    const scale = liveChart.options.scales.x;
    scale.max = Math.max(WINDOW_SECONDS, now);
    scale.min = scale.max - WINDOW_SECONDS;
    liveChart.data.datasets[0].data = samples;
    liveChart.update("none");

    const recent = samples.filter(s => s.x >= now - 2);
    $("sample-rate").textContent = recent.length > 2
        ? `${((recent.length - 1) / (recent[recent.length - 1].x - recent[0].x)).toFixed(1)} Hz`
        : "—";
}

// ---------- live data from either source ----------

function pushSample(strain, raw) {
    const t = (performance.now() - startTime) / 1000;
    samples.push({ x: t, y: strain, raw });
    totalSamples++;
    while (samples.length && samples[0].x < t - WINDOW_SECONDS - 2) samples.shift();
    $("live-strain").textContent = strain.toFixed(1);
    $("data-points").textContent = totalSamples;
}

function setSource(kind) {
    source = kind;
    const dot = $("sensor-dot");
    const labels = {
        hardware: ["Arduino connected", "Reading the strain gauge", "ARDUINO", "#159b72"],
        simulation: ["Simulation mode", "Hardware not connected", "SIMULATION", "#e5a447"],
        null: ["Not connected", "Connect the Arduino or use the simulator", "NO SOURCE", "#9aa3b4"],
    }[kind];
    $("sensor-title").textContent = labels[0];
    $("sensor-detail").textContent = labels[1];
    $("mode-text").textContent = labels[2];
    dot.style.background = labels[3];
    $("mode-dot").style.background = labels[3];

    $("connect-btn").textContent = kind === "hardware" ? "■ Disconnect" : "⚡ Connect Arduino";
    $("sim-btn").textContent = kind === "simulation" ? "■ Stop simulator" : "Simulator";
    $("tare-btn").disabled = kind !== "hardware";
    $("record-btn").disabled = !kind;
    $("chart-empty").classList.toggle("hidden", !!kind);
    $("chart-badge").textContent = kind ? "● LIVE" : "● OFFLINE";
    $("source-notice").textContent = kind === "simulation"
        ? "Simulator: the strain follows the weight you type below, using the beam size above and a hidden material."
        : "Cantilever beam: clamp one end, hang the weights at the free end, glue the gauge on the top face.";

    if (kind) {
        setStatus("Live", kind === "hardware" ? "Receiving data from the Arduino" : "Simulated readings");
    } else {
        setStatus("Ready", "Waiting for a data source");
        $("live-strain").textContent = "—";
    }
}

function setStatus(status, detail) {
    $("test-status").textContent = status;
    $("status-detail").textContent = detail;
}

// ---------- simulator ----------

function pickSimMaterial() {
    const withModulus = MATERIALS.filter(m => m.modulus_gpa);
    const chosen = withModulus.find(m => m.name === $("material-select").value);
    simMaterial = chosen || withModulus[Math.floor(Math.random() * withModulus.length)] || null;
}

function simulatorTick() {
    if (!simMaterial) return;
    const loadN = Math.max(0, num("load-input")) * GRAVITY / 1000;
    const strain = 1e6 * stressMPa(loadN) / (simMaterial.modulus_gpa * 1e3);
    pushSample(strain + gaussian() * 1.5, null);   // ±1.5 µε of electrical noise
}

async function startSimulator() {
    if (source) await stopSource();
    pickSimMaterial();
    if (!simMaterial) {
        alert("Add materials with a Young's modulus in the admin page first.");
        return;
    }
    resetLive();
    simTimer = setInterval(simulatorTick, 50);
    setSource("simulation");
}

// ---------- Arduino over USB (Web Serial, Chrome / Edge) ----------

// A line from the Arduino looks like "12345,-8123456" (milliseconds, raw HX711 counts).
function parseLine(line) {
    const parts = line.trim().split(",");
    if (parts.length !== 2) return null;
    const raw = Number(parts[1]);
    return Number.isFinite(raw) && parts[1].trim() !== "" ? raw : null;
}

function handleLine(line) {
    const raw = parseLine(line);
    if (raw === null) return;                 // startup text, comments, half lines...
    if (zeroRaw === null) zeroRaw = raw;      // first reading = zero until you press Tare
    pushSample((raw - zeroRaw) / num("calib-input"), raw);
}

async function connectArduino() {
    if (!("serial" in navigator)) {
        alert("Reading the Arduino needs Chrome or Edge (Web Serial). Open this page in one of them, or use the simulator.");
        return;
    }
    try {
        if (source) await stopSource();
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });
    } catch (error) {
        console.error("Could not open the serial port:", error);
        port = null;
        if (error.name !== "NotFoundError") alert(`Could not open the serial port: ${error.message}`);
        return;
    }

    resetLive();
    zeroRaw = null;
    const decoder = new TextDecoderStream();
    portClosed = port.readable.pipeTo(decoder.writable).catch(() => {});
    reader = decoder.readable.getReader();
    setSource("hardware");
    readLoop();
}

async function readLoop() {
    const myReader = reader;
    let buffer = "";
    try {
        while (true) {
            const { value, done } = await myReader.read();
            if (done) break;
            buffer += value;
            let newline;
            while ((newline = buffer.indexOf("\n")) >= 0) {
                handleLine(buffer.slice(0, newline));
                buffer = buffer.slice(newline + 1);
            }
        }
    } catch (error) {
        console.error("Serial read error:", error);
    }
    // Cable pulled out (or Disconnect pressed): clean up if we are still the active source.
    if (reader === myReader) await stopSource();
}

async function stopSource() {
    clearInterval(simTimer);
    simTimer = null;
    if (reader) {
        const oldReader = reader;
        reader = null;
        try { await oldReader.cancel(); } catch (_) { /* already closed */ }
        try { await portClosed; } catch (_) { /* ignore */ }
        try { await port.close(); } catch (_) { /* ignore */ }
        port = null;
    }
    setSource(null);
}

function tare() {
    const recent = samples.slice(-20).filter(s => s.raw !== null);
    if (recent.length < 3) { alert("Wait for some readings first."); return; }
    zeroRaw = mean(recent.map(s => s.raw));
    samples = [];
    setStatus("Live", "Zeroed. Hang the weights now.");
}

function resetLive() {
    samples = [];
    totalSamples = 0;
    startTime = performance.now();
    $("data-points").textContent = "0";
}

// ---------- load steps ----------

function recordStep() {
    const now = samples.length ? samples[samples.length - 1].x : 0;
    const recent = samples.filter(s => s.x >= now - 1).map(s => s.y);   // last second
    if (recent.length < 3) { alert("Not enough readings yet. Wait a moment and try again."); return; }

    const grams = Math.max(0, num("load-input"));
    steps.push({
        grams,
        load: grams * GRAVITY / 1000,
        strain: mean(recent),
        sd: sd(recent),
        n: recent.length,
    });
    stepsSource = source || stepsSource;
    saved = false;
    renderSteps();
    refreshAnalysis();
}

function renderSteps() {
    const body = $("steps-body");
    body.replaceChildren();
    if (!steps.length) {
        body.innerHTML = '<tr class="empty-row"><td colspan="3">No steps recorded.</td></tr>';
    }
    steps.forEach((step, index) => {
        const row = document.createElement("tr");
        const cells = [
            `${step.grams} g (${step.load.toFixed(2)} N)`,
            `${step.strain.toFixed(1)} ± ${step.sd.toFixed(1)}`,
        ];
        cells.forEach(text => {
            const cell = document.createElement("td");
            cell.textContent = text;
            row.appendChild(cell);
        });
        const del = document.createElement("td");
        const button = document.createElement("button");
        button.className = "btn-x";
        button.textContent = "×";
        button.title = "Remove this step";
        button.addEventListener("click", () => {
            steps.splice(index, 1);
            saved = false;
            renderSteps();
            refreshAnalysis();
        });
        del.appendChild(button);
        row.appendChild(del);
        body.appendChild(row);
    });
    $("clear-btn").disabled = !steps.length;
}

function clearSteps() {
    steps = [];
    saved = false;
    renderSteps();
    refreshAnalysis();
}

// ---------- analysis (Young's modulus + material guess, done by Django) ----------

function drawFit(analysis) {
    // Before 3 steps there is no fit yet; still plot the points using the local stress formula.
    const points = analysis
        ? analysis.points.map(p => ({ x: p.strain, y: p.stress }))
        : steps.map(s => ({ x: s.strain, y: stressMPa(s.load) }));
    fitChart.data.datasets[0].data = points;

    if (analysis) {
        const slope = analysis.modulus_gpa / 1e3;       // MPa per µε
        const maxX = Math.max(...points.map(p => p.x)) * 1.05;
        fitChart.data.datasets[1].data = [
            { x: 0, y: analysis.intercept_mpa },
            { x: maxX, y: analysis.intercept_mpa + slope * maxX },
        ];
    } else {
        fitChart.data.datasets[1].data = [];
    }
    fitChart.update("none");
    $("fit-empty").classList.toggle("hidden", points.length > 0);
}

function clearAnalysis(message) {
    lastAnalysis = null;
    $("modulus-value").textContent = "—";
    $("analysis-modulus").textContent = "—";
    $("analysis-error").textContent = "GPa";
    $("analysis-r2").textContent = "—";
    $("analysis-stress").textContent = "—";
    $("predicted-material").textContent = "Not available";
    $("prediction-description").textContent = "Complete the load steps to see the result.";
    $("confidence-value").textContent = "—";
    $("confidence-bar").style.width = "0%";
    $("ranking").replaceChildren();
    $("interpretation").querySelector("p").textContent = message;
    $("fit-badge").textContent = "NEEDS 3 STEPS";
    $("save-btn").disabled = true;
}

async function refreshAnalysis() {
    const ticket = ++analysisCounter;

    if (steps.length < 3) {
        drawFit(null);
        clearAnalysis("Record at least 3 load steps to calculate Young's modulus.");
        return;
    }

    let data;
    try {
        const response = await fetch("/api/analyze/", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRFToken": getCsrfToken() },
            body: JSON.stringify({ ...geometry(), points: steps.map(s => [s.load, s.strain]) }),
        });
        data = await response.json();
        if (!response.ok) throw new Error(data.error || `Server returned ${response.status}`);
    } catch (error) {
        if (ticket !== analysisCounter) return;
        drawFit(null);
        clearAnalysis(error.message);
        return;
    }
    if (ticket !== analysisCounter) return;   // a newer request is already on its way

    lastAnalysis = data;
    drawFit(data);
    renderAnalysis(data);
}

function renderAnalysis(a) {
    const modulus = a.modulus_gpa >= 100 ? a.modulus_gpa.toFixed(0) : a.modulus_gpa.toFixed(1);
    $("modulus-value").textContent = modulus;
    $("analysis-modulus").textContent = modulus;
    $("analysis-error").textContent = `GPa  (± ${a.modulus_error_gpa.toFixed(2)})`;
    $("analysis-r2").textContent = a.r_squared.toFixed(4);
    $("analysis-stress").textContent = a.max_stress_mpa.toFixed(1);
    $("fit-badge").textContent = `R² = ${a.r_squared.toFixed(3)}`;

    let quality;
    if (a.r_squared >= 0.99) quality = "Excellent linear fit.";
    else if (a.r_squared >= 0.95) quality = "Good fit. More load steps would tighten it.";
    else quality = "Poor fit. Check the gauge glue, the wiring, and let the reading settle before each step.";
    let text = `E = ${modulus} GPa from ${steps.length} steps. ${quality}`;
    if (a.strain_sign_flipped) text += " The gauge reads compression (negative strain), so the sign was flipped.";
    $("interpretation").querySelector("p").textContent = text;

    const p = a.prediction;
    if (p.name) {
        $("predicted-material").textContent = p.name;
        $("prediction-description").textContent = "Closest reference modulus in the database.";
        $("confidence-value").textContent = `${p.confidence}%`;
        $("confidence-bar").style.width = `${p.confidence}%`;
    } else {
        $("predicted-material").textContent = "No close match";
        $("prediction-description").textContent = p.closest
            ? `Nearest in the database: ${p.closest}, but the stiffness is too different.`
            : "The Material table has no reference moduli.";
        $("confidence-value").textContent = "—";
        $("confidence-bar").style.width = "0%";
    }

    const list = $("ranking");
    list.replaceChildren();
    p.ranking.forEach(item => {
        const li = document.createElement("li");
        li.textContent = `${item.name} (${item.modulus_gpa} GPa) · ${item.share}%`;
        list.appendChild(li);
    });

    $("save-btn").disabled = saved;
}

// ---------- saving & history ----------

function getCsrfToken() {
    const match = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
}

async function saveExperiment() {
    if (!lastAnalysis) return;
    const material = $("material-select").value;
    const payload = {
        material: material === "Unknown" ? null : material,
        source: stepsSource,
        ...geometry(),
        gauge_factor: num("gf-input"),
        points: steps.map(s => [Number(s.load.toFixed(5)), Number(s.strain.toFixed(3))]),
    };

    try {
        const response = await fetch("/api/experiments/", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRFToken": getCsrfToken() },
            body: JSON.stringify(payload),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `Server returned ${response.status}`);
        saved = true;
        $("save-btn").disabled = true;
        const hidden = stepsSource === "simulation" && simMaterial ? ` (simulated material: ${simMaterial.name})` : "";
        setStatus("Saved", `${data.id} stored${hidden}`);
        if (source === "simulation" && $("material-select").value === "Unknown") pickSimMaterial();
        await loadHistory();
    } catch (error) {
        console.error("Could not save experiment:", error);
        alert(`The experiment could not be saved: ${error.message}`);
    }
}

async function loadHistory() {
    try {
        const response = await fetch("/api/experiments/");
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        const data = await response.json();
        history = data.experiments.map(e => ({
            id: e.id,
            material: e.material,
            steps: e.steps,
            modulus: e.modulus == null ? "N/A" : `${Number(e.modulus).toFixed(1)} GPa`,
            r2: e.r_squared == null ? "N/A" : Number(e.r_squared).toFixed(4),
            result: e.confidence == null ? e.result : `${e.result} · ${Math.round(e.confidence)}%`,
        }));
        totalTests = data.total;
        renderHistory();
    } catch (error) {
        console.error("Could not load history:", error);
    }
}

function renderHistory() {
    $("total-tests").textContent = totalTests;
    const body = $("history-body");
    body.replaceChildren();

    if (!history.length) {
        body.innerHTML = '<tr class="empty-row"><td colspan="6">No experiments saved yet.</td></tr>';
        return;
    }

    history.forEach(item => {
        const row = document.createElement("tr");
        [item.id, item.material, item.steps, item.modulus, item.r2, item.result].forEach((value, index) => {
            const cell = document.createElement("td");
            if (index === 5) {
                const badge = document.createElement("span");
                badge.className = "result-pill";
                badge.textContent = value;
                cell.appendChild(badge);
            } else {
                cell.textContent = value;
            }
            row.appendChild(cell);
        });
        body.appendChild(row);
    });
}

function exportCSV() {
    if (!history.length) {
        alert("Save at least one experiment before exporting.");
        return;
    }
    const columns = ["Test ID", "Material", "Steps", "Young's modulus", "R2", "Prediction"];
    const escapeCSV = value => `"${String(value).replace(/"/g, '""')}"`;
    const rows = history.map(i => [i.id, i.material, i.steps, i.modulus, i.r2, i.result]);
    const csv = [columns, ...rows].map(row => row.map(escapeCSV).join(",")).join("\r\n");

    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "strain-gauge-experiments.csv";
    link.click();
    URL.revokeObjectURL(url);
}

// ---------- start-up ----------

document.addEventListener("DOMContentLoaded", () => {
    initializeCharts();
    setInterval(drawLive, 100);

    $("current-date").textContent = new Date().toLocaleDateString(
        "en-GB", { day: "2-digit", month: "short", year: "numeric" }
    ).toUpperCase();

    // Calibration follows the gauge factor until you type your own value.
    const syncCalibration = () => {
        if (!calibEdited) $("calib-input").value = theoreticalCounts().toFixed(1);
    };
    syncCalibration();
    $("gf-input").addEventListener("input", syncCalibration);
    $("calib-input").addEventListener("input", () => { calibEdited = true; });

    // Changing the beam size changes the stress, so recalculate.
    ["width-input", "thickness-input", "arm-input"].forEach(id =>
        $(id).addEventListener("change", () => { saved = false; refreshAnalysis(); })
    );
    $("material-select").addEventListener("change", () => {
        if (source === "simulation") pickSimMaterial();
    });

    $("connect-btn").addEventListener("click", () => source === "hardware" ? stopSource() : connectArduino());
    $("sim-btn").addEventListener("click", () => source === "simulation" ? stopSource() : startSimulator());
    $("tare-btn").addEventListener("click", tare);
    $("record-btn").addEventListener("click", recordStep);
    $("clear-btn").addEventListener("click", clearSteps);
    $("reset-btn").addEventListener("click", clearSteps);
    $("save-btn").addEventListener("click", saveExperiment);
    $("export-btn").addEventListener("click", exportCSV);

    setSource(null);
    renderSteps();
    drawFit(null);
    loadHistory();
});
