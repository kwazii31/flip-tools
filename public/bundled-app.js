export const bundledAppName = "flipper_studio_dev_api_87_1.fap";
const bundledDigest = "7682c3e769ed6ce65761f50d5cc4243cced476fbe69d3fea77a49bca684402a1";

export function bundledAppCompatibility(info) {
  const fields = new Map();
  for (const line of info.split(/\r?\n/)) {
    const match = line.match(/^\s*(firmware_target|firmware_api_major|firmware_api_minor)\s*:\s*(\S+)\s*$/);
    if (match) fields.set(match[1], match[2]);
  }
  const target = fields.get("firmware_target");
  const major = fields.get("firmware_api_major");
  const minor = fields.get("firmware_api_minor");
  if (!target || !major || !minor) {
    return { available: false, message: "Could not read the firmware target and API version. Use a FAP built for your firmware instead." };
  }
  if (target !== "7" || major !== "87" || minor !== "1") {
    return { available: false, message: `Your firmware reports target ${target}, API ${major}.${minor}; the bundled build targets Flipper Zero (7), API 87.1. Use a FAP built for your firmware instead.` };
  }
  return { available: true, message: "Firmware target 7 and API 87.1 match the bundled development build. Different firmware builds may still be incompatible; the Flipper checks the app when it opens." };
}

export async function loadBundledApp() {
  const response = await fetch("/flipper-studio.fap");
  if (!response.ok) throw new Error(`Could not load the bundled app (HTTP ${response.status}).`);
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (actual !== bundledDigest) throw new Error("The bundled app failed its integrity check. Reinstall Flipper Studio before retrying.");
  return new File([bytes], bundledAppName, { type: "application/octet-stream" });
}
