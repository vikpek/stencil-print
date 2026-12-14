// Web Bluetooth transport + print job builder for the Phomemo M08F.
// The M08F protocol is not published; the defaults follow sibling Phomemo printers.

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Some browsers reject with a bare string or an object without a message.
export const describe = e => e?.message || e?.name || (typeof e === 'string' && e) || JSON.stringify(e) || 'unknown error';
export const hex = buf => [...new Uint8Array(buf.buffer ?? buf, buf.byteOffset ?? 0, buf.byteLength)]
  .map(b => b.toString(16).padStart(2, '0')).join(' ');

const withTimeout = (promise, ms, what) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000} s`)), ms)),
]);

// Services seen on Phomemo printers and common BLE serial bridges.
const KNOWN_SERVICES = [
  0xff00, 0xffe0, 0xae30, 0xfee7, 0xae00, 0xff10, 0xfff0, 0x18f0,
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
];
const PREFERRED_WRITE = ['0000ff02', '49535343-8841', '0000ffe1', '0000ae01', 'bef8d6c9', '6e400002'];

export class Printer {
  constructor(log, onState, onStatus = () => {}) {
    this.log = log;
    this.onState = onState;
    this.onStatus = onStatus; // short progress text for the user
    this.device = null;
    this.char = null;
    this.cancelled = false;
    this.busy = false;
    this.forceResp = false;
  }

  get supported() { return !!navigator.bluetooth; }
  get connected() { return !!this.char; }
  get name() { return this.device?.name ?? ''; }

  async connect(showAll) {
    const opts = showAll
      ? { acceptAllDevices: true, optionalServices: KNOWN_SERVICES }
      : { filters: ['M08', 'M0', 'M8', 'Phomemo', 'Q', 'P8', 'T0'].map(namePrefix => ({ namePrefix })),
          optionalServices: KNOWN_SERVICES };
    this.stage = 'Choosing the printer';
    this.log('Requesting device…');
    const device = await navigator.bluetooth.requestDevice(opts);
    this.device = device;
    this.log(`Selected "${device.name}"`);
    device.addEventListener('gattserverdisconnected', () => {
      this.log('Disconnected.');
      this.char = null;
      this.onState();
    });

    this.stage = 'Connecting';
    this.onStatus(`Connecting to ${device.name || 'printer'}…`);
    let server;
    try {
      server = await withTimeout(device.gatt.connect(), 15000, 'Connecting');
    } catch (e) {
      this.log(`First connect attempt failed (${describe(e)}); retrying once`);
      try { device.gatt.disconnect(); } catch {}
      await sleep(800);
      server = await withTimeout(device.gatt.connect(), 20000, 'Connecting');
    }
    this.stage = 'Looking for the print service';
    this.onStatus('Connected, looking for the print service…');
    this.log('Connected. Discovering services…');
    // Some browsers (Bluefy) cannot list all services, so fall back to asking for each known one.
    let services = [];
    try { services = await withTimeout(server.getPrimaryServices(), 8000, 'Listing services'); }
    catch (e) { this.log(`Could not list services (${e.message}); probing known ones`); }
    if (!services.length) {
      for (const uuid of KNOWN_SERVICES) {
        try { services.push(await withTimeout(server.getPrimaryService(uuid), 4000, 'Service lookup')); }
        catch { /* not on this device */ }
      }
    }
    const writable = [];
    for (const s of services) {
      this.log(`service ${s.uuid}`);
      let chars = [];
      try { chars = await s.getCharacteristics(); } catch (e) { this.log(`  (no characteristics: ${e.message})`); }
      for (const c of chars) {
        const p = c.properties;
        const props = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter(k => p[k]).join(', ');
        this.log(`  char ${c.uuid}  [${props}]`);
        if (p.write || p.writeWithoutResponse) writable.push(c);
        if (p.notify || p.indicate) {
          try {
            await withTimeout(c.startNotifications(), 4000, 'Notifications');
            c.addEventListener('characteristicvaluechanged', ev =>
              this.log(`← ${c.uuid.slice(4, 8)}: ${hex(ev.target.value)}`));
          } catch (e) { this.log(`  (notify failed on ${c.uuid}: ${e.message})`); }
        }
      }
    }
    let char = null;
    for (const pref of PREFERRED_WRITE) {
      char = writable.find(c => c.uuid.startsWith(pref));
      if (char) break;
    }
    char ??= writable[0] ?? null;
    if (!char) {
      device.gatt.disconnect();
      throw new Error('No writable characteristic found on this device.');
    }
    this.char = char;
    this.forceResp = false;
    this.log(`Using write characteristic ${char.uuid}`);
    this.onState();
  }

  disconnect() { this.device?.gatt?.disconnect(); }
  cancel() { this.cancelled = true; }

  async writeChunk(bytes, wtype = 'auto') {
    const p = this.char.properties;
    if (!this.char.writeValueWithResponse) return this.char.writeValue(bytes); // older Web Bluetooth (Bluefy)
    const noResp = !this.forceResp && (wtype === 'noresp' || (wtype === 'auto' && p.writeWithoutResponse));
    if (noResp) {
      try { return await this.char.writeValueWithoutResponse(bytes); }
      catch (e) {
        if (wtype !== 'auto' || !p.write) throw e;
        this.log(`write-without-response failed (${e.message}); switching to with-response`);
        this.forceResp = true;
      }
    }
    await this.char.writeValueWithResponse(bytes);
  }

  async send(bytes, s, onProgress) {
    if (!this.char) throw new Error('Printer is not connected');
    if (this.busy) throw new Error('Already printing');
    this.busy = true;
    this.cancelled = false;
    const size = Math.min(512, Math.max(20, s.chunk || 128));
    try {
      for (let i = 0; i < bytes.length; i += size) {
        if (this.cancelled) throw new Error('Cancelled');
        await this.writeChunk(bytes.subarray(i, i + size), s.wtype);
        if (s.delay) await sleep(s.delay);
        onProgress?.(Math.min(1, (i + size) / bytes.length));
      }
    } finally {
      this.busy = false;
    }
  }

  async query(s) {
    for (const [name, cmd] of [['battery', [0x1f, 0x11, 0x08]], ['firmware', [0x1f, 0x11, 0x07]], ['paper', [0x1f, 0x11, 0x11]]]) {
      this.log(`→ ${name}: ${hex(new Uint8Array(cmd))}`);
      await this.writeChunk(new Uint8Array(cmd), s.wtype);
      await sleep(300);
    }
  }
}

// raster = { bits (1 = black, MSB first), widthBytes, height }
export function buildJob({ bits, widthBytes, height }, s) {
  const parts = [];
  if (s.proto === 'escpos') parts.push([0x1b, 0x40]);           // ESC @  init
  if (s.proto === 'm832') parts.push([0x1f, 0x11, 0x35, 0x00]); // raster data is uncompressed
  const per = s.block > 0 ? s.block : 65535;
  for (let y = 0; y < height; y += per) {
    const n = Math.min(per, height - y);
    parts.push([0x1d, 0x76, 0x30, 0x00, widthBytes & 255, widthBytes >> 8, n & 255, n >> 8]); // GS v 0
    parts.push(bits.subarray(y * widthBytes, (y + n) * widthBytes));
  }
  if (s.proto === 'escpos') parts.push([0x1b, 0x4a, s.feed & 255]); // ESC J  feed
  if (s.proto === 'm832') parts.push([0x1f, 0x11, 0x11]);           // status query ends the job
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Ruler pattern that shows where the real print width ends.
export function testPattern(w) {
  const h = 420, c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#000'; g.strokeStyle = '#000';
  g.lineWidth = 4; g.strokeRect(2, 2, w - 4, h - 4);
  g.font = '22px sans-serif'; g.textBaseline = 'top';
  for (let x = 0; x < w; x += 50) {
    const big = x % 100 === 0;
    g.fillRect(x, 4, 2, big ? 40 : 20);
    if (big) g.fillText(String(x), x + 5, 24);
  }
  g.font = 'bold 72px sans-serif';
  g.fillText('Hello M08F', 40, 90);
  g.font = '30px sans-serif';
  g.fillText(`width ${w} dots · ${new Date().toLocaleString()}`, 40, 180);
  for (let i = 0; i < 8; i++) g.fillRect(40 + i * 90, 250, 60, 60);
  for (let i = 1; i <= 6; i++) g.fillRect(800, 245 + i * 12, Math.max(0, Math.min(w - 840, 600)), i);
  g.font = '24px sans-serif';
  g.fillText('◄ left edge', 12, 360);
  g.textAlign = 'right'; g.fillText('right edge ►', w - 12, 360);
  const d = g.getImageData(0, 0, w, h).data;
  const bw = w >> 3, bits = new Uint8Array(bw * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < bw * 8; x++) {
    if (d[(y * w + x) * 4] < 128) bits[y * bw + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return { bits, widthBytes: bw, height: h };
}
