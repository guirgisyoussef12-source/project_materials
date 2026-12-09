// Shortcut: $("id") returns the HTML element with that id.
const $ = (id) => document.getElementById(id);

let chart;
let countdownTimer = null;
let running = false;
let history = [];
let totalTests = 0;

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
            plugins: { legend: { display: false }, tooltip: { displayColors: false } },
            scales: {
                x: {
                    title: { display: true, text: "Time (seconds)" },
                    ticks: { maxTicksLimit: 8, maxRotation: 0 },
                    grid: { color: "#f0f2f8" }
                },
                y: {
                    title: { display: true, text: "Sensor reading (ADC counts)" },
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
        status === "Error" ? "● ERROR" : "● READY";
}

// Lock / unlock the controls while a test is running.
function setControlsLocked(locked) {
    ["material-select", "duration-select", "weight-input", "mode-select", "reference-check"]
        .forEach(id => { $(id).disabled = locked; });
    $("start-btn").disabled = locked;
}

// Show the dashes again (used by reset and at the start of a test).
function clearResults() {
    $("peak-value").textContent = "0.0";
    $("decay-value").textContent = "—";
    $("elapsed-time").textContent = "0.00 s";
    $("data-points").textContent = "0";
    $("damping-ratio").textContent = "—";
    $("analysis-decay").textContent = "—";
    $("settling-time").textContent = "—";
    $("predicted-material").textContent = "Not available";
    $("prediction-description").textContent = "Complete a test to see the result.";
    $("confidence-value").textContent = "—";
    $("confidence-bar").style.width = "0%";
    $("interpretation").querySelector("p").textContent =
        "Run a test to see the sensor change caused by the weight.";
}

// Read Django's CSRF token from the cookie (needed for POST).
function getCsrfToken() {
    const match = document.cookie.match(/(?:^|; )csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
}

// Start button: ask the server to run one measurement.
async function startTest() {
    if (running) return;

    const duration = Number($("duration-select").value);
    const weight = Number($("weight-input").value);
    const isReference = $("reference-check").checked;
    const material = $("material-select").value;

    if (!(weight > 0)) {
        alert("Enter the hanging weight in grams.");
        return;
    }
    if (isReference && material === "Unknown") {
        alert("A reference test needs a known material. Choose one (e.g. Aluminum).");
        return;
    }

    running = true;
    clearResults();
    chart.data.labels = [];
    chart.data.datasets[0].data = [];
    chart.update("none");
    $("chart-empty").classList.add("hidden");
    setControlsLocked(true);
    $("reset-btn").disabled = true;

    // The server is busy reading the sensor, so we only count the seconds here.
    const startedAt = performance.now();
    setStatus("Running", "Hang the weight after about 3 seconds");
    countdownTimer = setInterval(() => {
        const seconds = Math.min((performance.now() - startedAt) / 1000, duration);
        $("elapsed-time").textContent = `${seconds.toFixed(2)} s`;
        if (seconds >= 3 && seconds < 3.5) setStatus("Running", "Hang the weight NOW");
    }, 100);

    try {
        const response = await fetch("/api/measure/", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-CSRFToken": getCsrfToken() },
            body: JSON.stringify({
                source: $("mode-select").value,
                duration,
                weight_g: weight,
                material: material === "Unknown" ? null : material,
                is_reference: isReference
            })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `Server returned ${response.status}`);
        showResult(data, isReference);
        await loadHistory();
    } catch (error) {
        console.error(error);
        setStatus("Error", error.message);
        $("chart-empty").classList.remove("hidden");
        alert(error.message);
    } finally {
        clearInterval(countdownTimer);
        running = false;
        setControlsLocked(false);
        $("reset-btn").disabled = false;
    }
}

// Draw the readings and fill in the numbers.
function showResult(data, isReference) {
    chart.data.labels = data.readings.map(r => r[0].toFixed(2));
    chart.data.datasets[0].data = data.readings.map(r => r[1]);
    chart.update("none");

    $("data-points").textContent = data.readings.length;
    $("elapsed-time").textContent = `${data.readings[data.readings.length - 1][0].toFixed(2)} s`;
    $("peak-value").textContent = data.delta.toFixed(1);
    $("damping-ratio").textContent = data.baseline.toFixed(1);
    $("analysis-decay").textContent = data.final.toFixed(1);
    $("settling-time").textContent = data.delta.toFixed(1);
    setStatus("Completed", `Saved as ${data.id}`);

    const note = $("interpretation").querySelector("p");

    if (isReference) {
        $("predicted-material").textContent = "Reference saved";
        $("prediction-description").textContent =
            "New tests are now compared with this one. Use the same strip size.";
        note.textContent = `Reference Δ = ${data.delta.toFixed(1)} counts. Keep the same strip, position and sensor for the next tests.`;
        return;
    }

    if (data.needs_reference) {
        $("predicted-material").textContent = "Need a reference";
        $("prediction-description").textContent =
            "Run a reference test first (tick the box, choose Aluminum).";
        note.textContent = "Without a reference test the modulus cannot be calculated.";
        return;
    }

    if (data.youngs_modulus_gpa == null) {
        $("predicted-material").textContent = "Unavailable";
        $("prediction-description").textContent = "The sensor did not change. Was the weight hung?";
        return;
    }

    $("decay-value").textContent = data.youngs_modulus_gpa.toFixed(1);
    $("predicted-material").textContent = data.predicted_material || "Unknown";
    $("prediction-description").textContent =
        `Estimated E = ${data.youngs_modulus_gpa.toFixed(1)} GPa`;
    const score = data.confidence || 0;
    $("confidence-value").textContent = `${score}%`;
    $("confidence-bar").style.width = `${score}%`;
    note.textContent = `Δ = ${data.delta.toFixed(1)} counts. A small Δ means a stiff material; a large Δ means a flexible one.`;
}

// Get the saved experiments from the server and show them.
async function loadHistory() {
    try {
        const response = await fetch("/api/experiments/");
        if (!response.ok) throw new Error(`Server returned ${response.status}`);
        const data = await response.json();
        history = data.experiments.map(e => ({
            id: e.id + (e.is_reference ? " (ref)" : ""),
            material: e.material,
            weight: e.weight_g == null ? "N/A" : `${e.weight_g} g`,
            delta: e.delta == null ? "N/A" : Number(e.delta).toFixed(1),
            modulus: e.modulus == null ? "N/A" : Number(e.modulus).toFixed(1),
            result: e.result
        }));
        totalTests = data.total;
        renderHistory();
    } catch (error) {
        console.error("Could not load history:", error);
    }
}

// Draw the history table.
function renderHistory() {
    $("total-tests").textContent = totalTests;
    if (!history.length) return;

    const body = $("history-body");
    body.replaceChildren();

    history.forEach(item => {
        const row = document.createElement("tr");
        const cells = [item.id, item.material, item.weight, item.delta, item.modulus, item.result];
        cells.forEach((value, index) => {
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

// Reset button: clear the chart and the numbers.
function resetTest() {
    if (running) return;
    chart.data.labels = [];
    chart.data.datasets[0].data = [];
    chart.update("none");
    $("chart-empty").classList.remove("hidden");
    clearResults();
    setStatus("Ready", "Waiting for a test");
}

// Export button: download the history as a CSV file.
function exportCSV() {
    if (!history.length) {
        alert("Run at least one test before exporting.");
        return;
    }

    const columns = ["Test ID", "Material", "Weight", "Delta (counts)",
        "Young's modulus (GPa)", "Prediction"];
    const escapeCSV = value => `"${String(value).replace(/"/g, '""')}"`;
    const rows = history.map(item => [
        item.id, item.material, item.weight, item.delta, item.modulus, item.result
    ]);
    const csv = [columns, ...rows].map(row => row.map(escapeCSV).join(",")).join("\r\n");

    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "strain-gauge-experiments.csv";
    link.click();
    URL.revokeObjectURL(url);
}

// Show the chosen data source in the sidebar and the top bar.
function updateModeLabels() {
    const hardware = $("mode-select").value === "hardware";
    $("mode-label").textContent = hardware ? "Hardware mode" : "Simulation mode";
    $("mode-pill-text").textContent = hardware ? "HARDWARE" : "SIMULATION";
}

// When the page loads: create the chart and connect the buttons.
document.addEventListener("DOMContentLoaded", () => {
    initializeChart();
    $("current-date").textContent = new Date().toLocaleDateString(
        "en-GB", { day: "2-digit", month: "short", year: "numeric" }
    ).toUpperCase();

    loadHistory();
    updateModeLabels();

    $("start-btn").addEventListener("click", startTest);
    $("reset-btn").addEventListener("click", resetTest);
    $("export-btn").addEventListener("click", exportCSV);
    $("mode-select").addEventListener("change", updateModeLabels);
});