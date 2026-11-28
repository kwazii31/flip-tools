const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PROMPT = ">: ";
const EOL = "\r\n";

export function appPath(name, category) {
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,100}\.fap$/i.test(name) || name.includes("..")) {
    throw new Error("Use a .fap filename containing only letters, numbers, spaces, dots, dashes, or underscores.");
  }
  if (!["Tools", "GPIO", "NFC", "RFID", "Sub-GHz", "Bluetooth", "Games", "Misc"].includes(category)) {
    throw new Error("Choose a valid app category.");
  }
  return `/ext/apps/${category}/${name}`;
}

export function checkResponse(response) {
  const error = response.match(/Storage error:\s*([^\r\n]+)/i);
  if (error) throw new Error(`Flipper storage error: ${error[1]}`);
  if (/Unknown command|Invalid arguments|Usage:/i.test(response)) {
    throw new Error("The firmware did not accept the requested command.");
  }
  return response;
}

export function rawSignalPath(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/.test(name)) {
    throw new Error("Signal names must contain only letters, numbers, dashes, or underscores.");
  }
  return `/ext/subghz/studio/${name}.sub`;
}

export function rawSignalFile(output, frequency) {
  const tokens = output.trim().split(/\s+/).filter(Boolean);
  if (tokens.some((token) => !/^[+-]\d+$/.test(token))) {
    throw new Error("The capture contains an overrun or an unexpected device response; try again.");
  }
  let pulses = tokens.map(Number);
  const firstPositive = pulses.findIndex((value) => value > 0);
  pulses = firstPositive < 0 ? [] : pulses.slice(firstPositive);
  if (pulses.length < 8 || pulses.length > 100000 || pulses.some((value, i) =>
    !Number.isSafeInteger(value) || value === 0 || (i > 0 && Math.sign(value) === Math.sign(pulses[i - 1]))
  )) throw new Error("The capture did not contain a valid alternating signal. Try again closer to the transmitter.");
  const lines = [];
  for (let i = 0; i < pulses.length; i += 512) lines.push(`RAW_Data: ${pulses.slice(i, i + 512).join(" ")}`);
  return `Filetype: Flipper SubGhz RAW File\nVersion: 1\nFrequency: ${frequency}\nPreset: FuriHalSubGhzPresetOok270Async\nProtocol: RAW\n${lines.join("\n")}\n`;
}

export class FlipperSerial {
  constructor(port, onDisconnect = () => {}) {
    this.port = port;
    this.onDisconnect = onDisconnect;
    this.buffer = "";
    this.waiter = null;
    this.closed = false;
  }

  async open() {
    await this.port.open({ baudRate: 115200 });
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.pump();
    await this.until(PROMPT);
    await this.send("device_info\r");
    // The echoed command separates its response from any extra startup prompts.
    await this.until(`device_info${EOL}`);
    const info = `device_info${EOL}${checkResponse(await this.until(PROMPT))}`;
    if (!/hardware_model\s*:/i.test(info)) {
      throw new Error("This device did not return Flipper hardware information.");
    }
    return info;
  }

  async pump() {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        this.buffer += decoder.decode(value, { stream: true });
        if (this.buffer.length > 1024 * 1024) throw new Error("Device response exceeded the buffer limit.");
        if (this.waiter) this.waiter();
      }
      if (!this.closed) throw new Error("The device disconnected.");
    } catch (error) {
      if (!this.closed) {
        this.failure = error;
        if (this.waiter) this.waiter();
        this.onDisconnect(error);
      }
    }
  }

  async untilAny(markers, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (true) {
      const matches = markers.map((marker) => ({ marker, index: this.buffer.indexOf(marker) }))
        .filter((match) => match.index !== -1).sort((a, b) => a.index - b.index);
      if (matches.length) {
        const { marker, index } = matches[0];
        const result = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + marker.length);
        return { result, marker };
      }
      if (this.failure) throw this.failure;
      if (this.closed) throw new Error("The serial connection is closed.");
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("Timed out waiting for the Flipper. Reconnect and try again.");
      await new Promise((resolve) => {
        const timer = setTimeout(() => { this.waiter = null; resolve(); }, remaining);
        this.waiter = () => { clearTimeout(timer); this.waiter = null; resolve(); };
      });
    }
  }

  async until(marker, timeout = 15000) {
    return (await this.untilAny([marker], timeout)).result;
  }

  send(text) { return this.writer.write(encoder.encode(text)); }

  async command(command, allowMissing = false) {
    await this.send(`${command}\r`);
    const response = await this.until(PROMPT);
    if (allowMissing && /Storage error:\s*(file\/dir not exist|invalid name\/path)/i.test(response)) return null;
    return checkResponse(response);
  }

  async install(file, category, progress = () => {}) {
    const path = appPath(file.name, category);
    if (!file.size || file.size > 2 * 1024 * 1024) throw new Error("The FAP must be between 1 byte and 2 MiB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length !== file.size || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
      throw new Error("This file is not an ELF-based Flipper application.");
    }
    await this.writeNewFile(path, bytes, ["/ext/apps", `/ext/apps/${category}`], progress);
    return path;
  }

  async writeNewFile(path, bytes, directories, progress = () => {}) {
    for (const dir of directories) {
      const stat = await this.command(`storage stat "${dir}"`, true);
      if (stat === null) await this.command(`storage mkdir "${dir}"`);
      else if (!/\bDirectory\b/.test(stat)) throw new Error(`${dir} is not a directory.`);
    }
    if (await this.command(`storage stat "${path}"`, true) !== null) {
      throw new Error("A file with this filename already exists. Choose another name or remove the existing file on the Flipper.");
    }
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      const chunk = bytes.subarray(offset, Math.min(offset + 8192, bytes.length));
      await this.send(`storage write_chunk "${path}" ${chunk.length}\r`);
      await this.until(EOL);
      const ready = await this.until(EOL, 60000);
      checkResponse(ready);
      if (ready.trim() !== "Ready") throw new Error(`Unexpected Flipper response: ${ready.trim()}`);
      await this.writer.write(chunk);
      checkResponse(await this.until(PROMPT, 60000));
      progress(Math.min(offset + chunk.length, bytes.length) / bytes.length);
    }
    const stat = await this.command(`storage stat "${path}"`);
    const size = stat.match(/File, size:\s*(\d+)/);
    if (!size || Number(size[1]) !== bytes.length) throw new Error("The uploaded file size did not match. Remove the incomplete file before retrying.");
  }

  async capture(name, frequency, seconds) {
    const path = rawSignalPath(name);
    if (!Number.isInteger(frequency) || !((frequency >= 299999755 && frequency <= 348000000) ||
      (frequency >= 386999938 && frequency <= 464000000) || (frequency >= 778999847 && frequency <= 928000000))) {
      throw new Error("Frequency is outside the documented internal-radio ranges.");
    }
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10) throw new Error("Capture duration must be 1–10 seconds.");
    if (await this.command(`storage stat "${path}"`, true) !== null) throw new Error("A capture with that name already exists.");
    await this.send(`subghz rx_raw ${frequency}\r`);
    const start = await this.untilAny(["Press CTRL+C to stop\r\n", PROMPT]);
    if (start.marker === PROMPT) throw new Error(`Could not start capture: ${start.result.trim()}`);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    await this.send("\x03");
    const output = await this.until(PROMPT, 15000);
    const data = rawSignalFile(output, frequency);
    await this.writeNewFile(path, encoder.encode(data), ["/ext/subghz", "/ext/subghz/studio"]);
    return path;
  }

  async listCaptures() {
    const response = await this.command('storage list "/ext/subghz/studio"', true);
    if (response === null) return [];
    return [...response.matchAll(/\[F\]\s+([A-Za-z0-9][A-Za-z0-9_-]{0,60})\.sub\s+\d+b/gi)].map((match) => match[1]);
  }

  async transmit(name) {
    const path = rawSignalPath(name);
    const result = (await this.command(`subghz tx_from_file ${path} 1 0`)).replace(/\x1b\[[0-9;]*m/g, "");
    if (!result.includes("Listening at") || /subghz tx_from_file:.*error|restricted|missing|mismatch|not supported/i.test(result)) {
      throw new Error(`The Flipper did not confirm transmission: ${result.trim()}`);
    }
    return result;
  }

  async press(key) {
    if (!["up", "down", "left", "right", "ok", "back"].includes(key)) throw new Error("Invalid button.");
    return this.command(`input send ${key} short`);
  }

  async openApp(name) {
    if (!["Sub-GHz", "NFC", "125 kHz RFID", "Infrared", "GPIO", "Bad KB", "Archive"].includes(name)) {
      throw new Error("Invalid application.");
    }
    const response = await this.command(`loader open "${name}"`);
    const status = await this.command("loader info");
    if (!status.includes(`Application "${name}" is running`)) {
      throw new Error(`Could not confirm app launch: ${response.trim()} ${status.trim()}`);
    }
  }

  async close() {
    this.closed = true;
    if (this.waiter) this.waiter();
    if (this.reader) { await this.reader.cancel(); this.reader.releaseLock(); }
    if (this.writer) this.writer.releaseLock();
    await this.port.close();
  }
}
