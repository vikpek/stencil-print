// Stencil styles. Each turns an image into either black-on-transparent line art
// (kind 'stencil') or an adjusted greyscale image (kind 'photo', dithered at print time).

const MAX_SIDE = 1400; // working resolution; keeps sliders responsive on a tablet

export const FILTERS = [
  { id: 'sketch', name: 'Line sketch', params: [
    { key: 'detail', label: 'Line fineness', min: 0.6, max: 6, step: 0.2, def: 5 },
    { key: 'sens', label: 'Amount of lines', min: 0.5, max: 12, step: 0.25, def: 9 },
    { key: 'fill', label: 'Fill dark areas', min: 0, max: 200, step: 5, def: 0 },
  ] },
  { id: 'outline', name: 'Outline (edges)', params: [
    { key: 'smooth', label: 'Smoothing', min: 0, max: 6, step: 0.25, def: 1.5 },
    { key: 'sens', label: 'Amount of lines', min: 10, max: 200, step: 2, def: 150 },
  ] },
  { id: 'threshold', name: 'Threshold', params: [
    { key: 'level', label: 'Darkness cut-off', min: 10, max: 245, step: 1, def: 128 },
    { key: 'smooth', label: 'Smoothing', min: 0, max: 5, step: 0.25, def: 0 },
  ] },
  { id: 'adaptive', name: 'Adaptive (photo of a drawing)', params: [
    { key: 'radius', label: 'Area size', min: 4, max: 80, step: 1, def: 20 },
    { key: 'offset', label: 'Cleanliness', min: 0, max: 40, step: 1, def: 8 },
  ] },
  { id: 'halftone', name: 'Halftone dots', params: [
    { key: 'cell', label: 'Dot size', min: 4, max: 30, step: 1, def: 10 },
    { key: 'bright', label: 'Brightness', min: -100, max: 100, step: 2, def: 0 },
  ] },
  { id: 'photo', name: 'Original (no stencil)', photo: true, params: [
    { key: 'bright', label: 'Brightness', min: -100, max: 100, step: 2, def: 0 },
    { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 2, def: 0 },
  ] },
];

export const filterById = id => FILTERS.find(f => f.id === id);
export const defaultParams = f => Object.fromEntries(f.params.map(p => [p.key, p.def]));

function boxBlurPass(src, dst, w, h, r, horizontal) {
  const n = 2 * r + 1;
  const outer = horizontal ? h : w, inner = horizontal ? w : h;
  const stride = horizontal ? 1 : w;
  for (let o = 0; o < outer; o++) {
    const base = horizontal ? o * w : o;
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[base + Math.min(inner - 1, Math.max(0, k)) * stride];
    for (let i = 0; i < inner; i++) {
      dst[base + i * stride] = sum / n;
      const add = Math.min(inner - 1, i + r + 1), sub = Math.max(0, i - r);
      sum += src[base + add * stride] - src[base + sub * stride];
    }
  }
}

// Gaussian approximated by three box blurs.
function blur(src, w, h, sigma) {
  const r = Math.round(sigma - 0.5);
  if (sigma <= 0 || r < 1) return sigma >= 0.4 ? blurR(src, w, h, 1, 1) : src;
  return blurR(src, w, h, r, 3);
}
function blurR(src, w, h, r, passes) {
  let a = Float32Array.from(src), b = new Float32Array(src.length);
  for (let i = 0; i < passes; i++) {
    boxBlurPass(a, b, w, h, r, true);
    boxBlurPass(b, a, w, h, r, false);
  }
  return a;
}

function dilate(bin, w, h, r) {
  const tmp = new Uint8Array(bin.length), out = new Uint8Array(bin.length);
  for (let y = 0; y < h; y++) {
    let count = 0;
    const row = y * w;
    for (let x = 0; x < Math.min(r, w); x++) count += bin[row + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) count += bin[row + x + r];
      if (x - r - 1 >= 0) count -= bin[row + x - r - 1];
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(r, h); y++) count += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) count += tmp[(y + r) * w + x];
      if (y - r - 1 >= 0) count -= tmp[(y - r - 1) * w + x];
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

function invertBin(bin) {
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin[i] ^ 1;
  return out;
}

// img: anything drawImage accepts. crop: {x, y, w, h} in source pixels.
// Returns { canvas, kind, k } where k = canvas pixels per source pixel.
export function process(img, filterId, p, { invert = false, thick = 0, crop = null } = {}) {
  const cx = crop?.x ?? 0, cy = crop?.y ?? 0;
  const sw = crop?.w ?? img.naturalWidth ?? img.width, sh = crop?.h ?? img.naturalHeight ?? img.height;
  const k = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, cx, cy, sw, sh, 0, 0, w, h);
  const image = g.getImageData(0, 0, w, h), d = image.data, n = w * h;

  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = d[i * 4 + 3] / 255;
    lum[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) * a + 255 * (1 - a);
  }

  if (filterId === 'photo') {
    const C = p.contrast * 1.5, f = (259 * (C + 255)) / (255 * (259 - C));
    for (let i = 0; i < n; i++) {
      let v = f * (lum[i] - 128) + 128 + p.bright * 1.2;
      if (invert) v = 255 - v;
      d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = Math.max(0, Math.min(255, v));
    }
    g.putImageData(image, 0, 0);
    return { canvas, kind: 'photo', k };
  }

  let bin = new Uint8Array(n);
  if (filterId === 'threshold') {
    const s = blur(lum, w, h, p.smooth);
    for (let i = 0; i < n; i++) bin[i] = s[i] < p.level ? 1 : 0;
  } else if (filterId === 'adaptive') {
    const s = blur(lum, w, h, 0.8), mean = blurR(lum, w, h, Math.round(p.radius), 2);
    for (let i = 0; i < n; i++) bin[i] = s[i] < mean[i] - p.offset ? 1 : 0;
  } else if (filterId === 'outline') {
    const s = blur(lum, w, h, p.smooth), thr = 210 - p.sens;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = s[i - w + 1] + 2 * s[i + 1] + s[i + w + 1] - s[i - w - 1] - 2 * s[i - 1] - s[i + w - 1];
      const gy = s[i + w - 1] + 2 * s[i + w] + s[i + w + 1] - s[i - w - 1] - 2 * s[i - w] - s[i - w + 1];
      bin[i] = Math.hypot(gx, gy) > thr ? 1 : 0;
    }
  } else if (filterId === 'halftone') {
    const q = (2 * Math.PI) / (p.cell * Math.SQRT2);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const t = (Math.cos((x + y) * q) * Math.cos((x - y) * q) + 1) / 2;
      bin[y * w + x] = (lum[y * w + x] + p.bright * 1.2) / 255 < t ? 1 : 0;
    }
  } else { // sketch: difference of Gaussians, plus optional solid fill of dark areas
    const sigma = 6.6 - p.detail; // slider runs fine → coarse
    const g1 = blur(lum, w, h, sigma), g2 = blur(lum, w, h, sigma * 1.6), eps = 12.5 - p.sens;
    for (let i = 0; i < n; i++) bin[i] = (g1[i] - g2[i] < -eps || g1[i] < p.fill) ? 1 : 0;
  }

  if (invert) bin = invertBin(bin);
  if (thick > 0) bin = dilate(bin, w, h, thick);
  else if (thick < 0) bin = invertBin(dilate(invertBin(bin), w, h, -thick));

  for (let i = 0; i < n; i++) {
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 0;
    d[i * 4 + 3] = bin[i] ? 255 : 0;
  }
  g.putImageData(image, 0, 0);
  return { canvas, kind: 'stencil', k };
}
