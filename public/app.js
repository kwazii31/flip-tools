import { FlipperSerial } from "./serial.js";
import { bundledAppCompatibility, loadBundledApp } from "./bundled-app.js";

const $ = (selector) => document.querySelector(selector);
$(".skip-link").addEventListener("click", (event) => {
  event.preventDefault();
  $("#main-content").focus();
});
const pages = ["overview", "library", "install", "control", "signals", "settings", "learn"];
let device = null;
let busy = false;
let toastTimer;
let catalogApps = [];
let catalogLimit = 36;
let studioCompatibility = null;
let studioInstalledThisConnection = false;
const defaults = { theme: "light", frequency: 433920000, seconds: 5 };
let settings = { ...defaults };

function toast(message, error = false) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.toggle("error", error);
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.hidden = true; }, 6500);
}

function renderPage() {
  const page = pages.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  for (const id of pages) $(`#${id}`).hidden = id !== page;
  document.querySelectorAll("[data-page]").forEach((link) => {
    link.classList.toggle("active", link.dataset.page === page);
    if (link.dataset.page === page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  $("#breadcrumb").textContent = { overview: "OVERVIEW", library: "APP LIBRARY", install: "INSTALL A FILE", control: "DEVICE CONTROL", signals: "SIGNAL LAB", settings: "SETTINGS", learn: "FIELD GUIDE" }[page];
  window.scrollTo(0, 0);
}

function renderConnection() {
  const connected = Boolean(device);
  $("#status-text").textContent = connected ? "Connected" : "Not connected";
  $("#status-dot").classList.toggle("connected", connected);
  for (const selector of ["#connect", "#hero-connect", "#panel-connect"]) {
    const button = $(selector);
    button.disabled = busy;
    button.textContent = connected ? "Disconnect" : (selector === "#hero-connect" ? "Connect your Flipper ↗" : "Connect device ↗");
  }
  $("#install-button").disabled = busy || !connected;
  document.querySelectorAll(".needs-device").forEach((button) => { button.disabled = busy || !connected; });
  $("#studio-install-shortcut").hidden = !connected;
  $("#studio-install-open").disabled = busy;
  $("#studio-install-button").disabled = busy || !connected || !studioCompatibility?.available || studioInstalledThisConnection;
  $("#studio-install-close").disabled = busy;
  $("#studio-choose-file").disabled = busy;
  $("#studio-compatibility").textContent = studioCompatibility?.message || "Connect your Flipper to check the firmware.";
  if (!connected) {
    $("#device-title").textContent = "Your Flipper is waiting.";
    $("#device-description").textContent = "Plug it in with a USB data cable to see your device details.";
    $("#device-info").hidden = true;
    $("#device-info").textContent = "";
  }
}

async function disconnect() {
  const previous = device;
  device = null;
  studioCompatibility = null;
  studioInstalledThisConnection = false;
  renderConnection();
  if (previous) await previous.close();
}

async function connect() {
  if (busy) return;
  if (device) {
    busy = true;
    renderConnection();
    try { await disconnect(); toast("Flipper disconnected."); }
    catch (error) { toast(`Disconnect failed: ${error.message}`, true); }
    finally { busy = false; renderConnection(); }
    return;
  }
  if (!navigator.serial) {
    toast("Web Serial is unavailable. Use Chrome or Edge on localhost, or the desktop app.", true);
    return;
  }
  busy = true;
  renderConnection();
  let connection;
  try {
    const port = await navigator.serial.requestPort();
    connection = new FlipperSerial(port, (error) => {
      if (device === connection) {
        device = null;
        studioCompatibility = null;
        studioInstalledThisConnection = false;
        renderConnection();
        if ($("#studio-install-dialog").open) $("#studio-install-result").textContent = `Device disconnected: ${error.message}`;
        connection.close().catch((closeError) => console.error("Could not close the disconnected port:", closeError));
        toast(error.message, true);
      }
    });
    const info = await connection.open();
    device = connection;
    studioCompatibility = bundledAppCompatibility(info);
    $("#device-title").textContent = "You're connected.";
    $("#device-description").textContent = "Device information from the Flipper CLI:";
    $("#device-info").textContent = info.trim();
    $("#device-info").hidden = false;
    toast("Flipper connected.");
  } catch (error) {
    if (connection) {
      try { await connection.close(); } catch (closeError) { console.error("Could not close the port:", closeError); }
    }
    toast(error.name === "NotFoundError" ? "No device selected." : `Connection failed: ${error.message}`, true);
  } finally { busy = false; renderConnection(); }
  if (device && device === connection) showStudioInstall();
}

document.querySelectorAll("#connect, #hero-connect, #panel-connect").forEach((button) => button.addEventListener("click", connect));

function showStudioInstall() {
  if (!device || busy) return;
  $("#studio-install-result").textContent = "";
  $("#studio-progress").hidden = true;
  if (studioInstalledThisConnection) $("#studio-install-result").textContent = "Flipper Studio was copied during this connection. Open Apps → Tools on your Flipper.";
  $("#studio-install-close").textContent = studioInstalledThisConnection ? "Done" : "Not now";
  renderConnection();
  const dialog = $("#studio-install-dialog");
  if (!dialog.open) dialog.showModal();
}

document.querySelectorAll("#studio-install-open, #studio-install-open-page").forEach((button) => button.addEventListener("click", showStudioInstall));
$("#studio-install-close").addEventListener("click", () => $("#studio-install-dialog").close());
$("#studio-install-dialog").addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
$("#studio-choose-file").addEventListener("click", () => {
  $("#studio-install-dialog").close();
  location.hash = "install";
  renderPage();
  $("#app-file").focus();
});
$("#studio-install-button").addEventListener("click", async () => {
  if (!device || busy || !studioCompatibility?.available) return;
  busy = true;
  renderConnection();
  const result = $("#studio-install-result");
  const progress = $("#studio-progress");
  progress.value = 0;
  progress.hidden = false;
  result.textContent = "Preparing the bundled app…";
  let transferring = false;
  try {
    const file = await loadBundledApp();
    result.textContent = "Installing… Keep your Flipper connected.";
    transferring = true;
    const path = await device.install(file, "Tools", (value) => { progress.value = value; });
    studioInstalledThisConnection = true;
    result.textContent = `Copied to ${path}. Open Apps → Tools → Flipper Studio on your Flipper. The device has not yet verified that it can run the app.`;
    $("#studio-install-close").textContent = "Done";
    toast("Flipper Studio copied to your device.");
  } catch (error) {
    result.textContent = `Install failed: ${error.message}${transferring ? " If the transfer started, a partial file may remain on the SD card." : ""}`;
    toast(`Install failed: ${error.message}`, true);
    if (transferring && device) {
      try { await disconnect(); } catch (closeError) { console.error("Could not close the port:", closeError); }
    }
  } finally { busy = false; renderConnection(); }
});

$("#install-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!device || busy) return;
  const file = $("#app-file").files[0];
  if (!file) return;
  busy = true;
  renderConnection();
  const progress = $("#progress");
  const result = $("#install-result");
  progress.value = 0;
  progress.hidden = false;
  result.textContent = "Installing… Keep your Flipper connected.";
  try {
    const path = await device.install(file, $("#category").value, (value) => { progress.value = value; });
    result.textContent = `Copied to ${path}. Open it from Apps on your Flipper. Firmware compatibility and app behavior have not been verified.`;
    toast("App file copied to your Flipper.");
  } catch (error) {
    result.textContent = `Install failed: ${error.message} An incomplete file may remain on the SD card. Reconnect before trying again.`;
    toast(`Install failed: ${error.message}`, true);
    try { await disconnect(); }
    catch (closeError) { console.error("Could not close the port after the failed transfer:", closeError); }
  } finally { busy = false; renderConnection(); }
});

function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  $("#theme").value = settings.theme;
  $("#frequency").value = settings.frequency;
  $("#seconds").value = settings.seconds;
  $("#default-frequency").value = settings.frequency;
  $("#default-seconds").value = settings.seconds;
}

try {
  const saved = JSON.parse(localStorage.getItem("flipper-studio-settings") || "null");
  if (saved && ["light", "dark"].includes(saved.theme) &&
      Number.isInteger(saved.frequency) && saved.frequency >= 299999755 && saved.frequency <= 928000000 &&
      Number.isInteger(saved.seconds) && saved.seconds >= 1 && saved.seconds <= 10) settings = saved;
  else if (saved) toast("Saved settings were invalid; defaults are in use.", true);
} catch (error) {
  toast(`Could not read local settings: ${error.message}`, true);
}
applySettings();

$("#settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const next = { theme: $("#theme").value, frequency: Number($("#default-frequency").value), seconds: Number($("#default-seconds").value) };
  if (!Number.isInteger(next.frequency) || !((next.frequency >= 299999755 && next.frequency <= 348000000) ||
      (next.frequency >= 386999938 && next.frequency <= 464000000) || (next.frequency >= 778999847 && next.frequency <= 928000000))) {
    $("#settings-result").textContent = "Choose a frequency within a supported internal-radio range.";
    return;
  }
  try {
    localStorage.setItem("flipper-studio-settings", JSON.stringify(next));
    settings = next;
    applySettings();
    $("#settings-result").textContent = "Settings saved on this computer.";
  } catch (error) {
    $("#settings-result").textContent = `Could not save settings: ${error.message}`;
  }
});

async function deviceAction(action, result) {
  if (!device || busy) return;
  busy = true;
  renderConnection();
  try { await action(device); }
  catch (error) {
    result.textContent = `Device operation failed: ${error.message}. Reconnect before trying again.`;
    toast(error.message, true);
    try { await disconnect(); } catch (closeError) { console.error("Could not close the port:", closeError); }
  } finally { busy = false; renderConnection(); }
}

document.querySelectorAll("[data-key]").forEach((button) => button.addEventListener("click", () => {
  deviceAction(async (current) => {
    await current.press(button.dataset.key);
    $("#control-result").textContent = `Sent ${button.dataset.key}.`;
  }, $("#control-result"));
}));
document.querySelectorAll("[data-launch]").forEach((button) => button.addEventListener("click", () => {
  deviceAction(async (current) => {
    await current.openApp(button.dataset.launch);
    $("#launch-result").textContent = `${button.dataset.launch} opened on the Flipper.`;
  }, $("#launch-result"));
}));
$("#diagnostics").addEventListener("click", () => {
  deviceAction(async (current) => {
    const power = await current.command("info power");
    const storage = await current.command("storage info /ext");
    $("#diagnostics-result").hidden = false;
    $("#diagnostics-result").textContent = `${power.trim()}\n\n${storage.trim()}`;
  }, $("#control-result"));
});

async function refreshSignals(current) {
  const names = await current.listCaptures();
  const list = $("#signal-list");
  list.replaceChildren();
  if (!names.length) { list.textContent = "No Studio captures found."; return; }
  for (const name of names) {
    const row = document.createElement("div");
    row.className = "signal-row";
    const label = document.createElement("span");
    label.textContent = name;
    const send = document.createElement("button");
    send.className = "button button-outline needs-device";
    send.textContent = "Transmit";
    send.addEventListener("click", () => {
      if (!confirm(`Transmit "${name}" once? Only use equipment you own or are authorized to test. Rolling codes may desynchronize.`)) return;
      deviceAction(async (connected) => {
        await connected.transmit(name);
        $("#capture-result").textContent = `The firmware completed the transmit command for ${name}. Reception was not verified.`;
      }, $("#capture-result"));
    });
    row.append(label, send);
    list.append(row);
  }
}

$("#refresh-signals").addEventListener("click", () => deviceAction(refreshSignals, $("#capture-result")));
$("#capture-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("#signal-name").value;
  const frequency = Number($("#frequency").value);
  const seconds = Number($("#seconds").value);
  deviceAction(async (current) => {
    $("#capture-result").textContent = "Listening now. Press your own remote; keep the Flipper connected.";
    const path = await current.capture(name, frequency, seconds);
    $("#capture-result").textContent = `Raw capture saved to ${path}. A saved file does not prove a usable signal was captured.`;
    await refreshSignals(current);
  }, $("#capture-result"));
});

function renderCatalog() {
  const query = $("#catalog-search").value.trim().toLowerCase();
  const category = $("#catalog-category").value;
  const filtered = catalogApps.filter((app) => (!category || app.category === category) &&
    `${app.id} ${app.category}`.toLowerCase().includes(query));
  const results = $("#catalog-results");
  results.replaceChildren();
  for (const app of filtered.slice(0, catalogLimit)) {
    const card = document.createElement("article");
    const title = document.createElement("h3");
    title.textContent = app.id.replace(/[_-]+/g, " ");
    const description = document.createElement("p");
    description.textContent = `${app.category} · Security and compatibility unverified`;
    const link = document.createElement("a");
    link.href = `https://github.com/flipperdevices/flipper-application-catalog/blob/main/applications/${encodeURIComponent(app.category)}/${encodeURIComponent(app.id)}/manifest.yml`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Review manifest ↗";
    card.append(title, description, link);
    results.append(card);
  }
  $("#catalog-status").textContent = `${filtered.length} matching apps · showing ${Math.min(filtered.length, catalogLimit)}. Installation is available through Flipper Lab.`;
  $("#catalog-more").hidden = filtered.length <= catalogLimit;
}

$("#load-catalog").addEventListener("click", async () => {
  const button = $("#load-catalog");
  button.disabled = true;
  $("#catalog-status").textContent = "Loading the public catalog from GitHub…";
  try {
    const response = await fetch("/api/catalog");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    catalogApps = data.apps.sort((a, b) => a.id.localeCompare(b.id));
    const categorySelect = $("#catalog-category");
    categorySelect.replaceChildren(new Option("All categories", ""));
    [...new Set(catalogApps.map((app) => app.category))].sort().forEach((category) => categorySelect.add(new Option(category, category)));
    catalogLimit = 36;
    renderCatalog();
  } catch (error) { $("#catalog-status").textContent = `Could not load catalog: ${error.message}`; }
  finally { button.disabled = false; }
});
["#catalog-search", "#catalog-category"].forEach((selector) => $(selector).addEventListener("input", () => {
  if (!catalogApps.length) return;
  catalogLimit = 36;
  renderCatalog();
}));
$("#catalog-more").addEventListener("click", () => { catalogLimit += 36; renderCatalog(); });

window.addEventListener("hashchange", renderPage);
renderPage();
renderConnection();
