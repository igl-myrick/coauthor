// Converts the newer CSS color functions to sRGB, following CSS Color Level 4
// (https://www.w3.org/TR/css-color-4/): hsl §7, hwb §8, lab/lch/oklab/oklch §9, and the
// conversion matrices from its sample code, §18. Out-of-gamut results are clamped per channel
// rather than gamut-mapped: close enough for text and highlight colors.

import { clamp01, parseAlpha, parseNumberOrPercent, splitColorArgs } from './css-syntax';

type Rgb = [r: number, g: number, b: number];
type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

const multiply = (m: Mat3, [x, y, z]: Vec3): Vec3 => [
  m[0][0] * x + m[0][1] * y + m[0][2] * z,
  m[1][0] * x + m[1][1] * y + m[1][2] * z,
  m[2][0] * x + m[2][1] * y + m[2][2] * z,
];

// §18: XYZ (D65) to linear-light sRGB.
const XYZ_D65_TO_LINEAR_SRGB: Mat3 = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];

// §18: Bradford chromatic adaptation from D50 to D65.
const D50_TO_D65: Mat3 = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];

// §18: OKLab to non-linear LMS, and linear LMS to XYZ (D65).
const OKLAB_TO_LMS: Mat3 = [
  [1.0, 0.3963377773761749, 0.2158037573099136],
  [1.0, -0.1055613458156586, -0.0638541728258133],
  [1.0, -0.0894841775298119, -1.2914855480194092],
];
const LMS_TO_XYZ_D65: Mat3 = [
  [1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
  [-0.0405757452148008, 1.112286803280317, -0.0717110580655164],
  [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
];

// §9.1 / §18: the D50 reference white, as XYZ.
const D50_WHITE: Vec3 = [0.3457 / 0.3585, 1.0, (1.0 - 0.3457 - 0.3585) / 0.3585];

/** §18: sRGB transfer function (linear light to gamma-encoded), extended to negative values. */
const gammaEncode = (c: number): number => {
  const abs = Math.abs(c);
  return abs > 0.0031308 ? Math.sign(c) * (1.055 * abs ** (1 / 2.4) - 0.055) : 12.92 * c;
};

const xyzD65ToSrgb = (xyz: Vec3): Rgb =>
  multiply(XYZ_D65_TO_LINEAR_SRGB, xyz).map(gammaEncode) as Rgb;

function labToSrgb(l: number, a: number, b: number): Rgb {
  // §18 lab_to_xyz: CIE Lab (D50) to XYZ (D50).
  const kappa = 24389 / 27;
  const epsilon = 216 / 24389;
  const f1 = (l + 16) / 116;
  const f0 = a / 500 + f1;
  const f2 = f1 - b / 200;
  const xyz: Vec3 = [
    (f0 ** 3 > epsilon ? f0 ** 3 : (116 * f0 - 16) / kappa) * D50_WHITE[0],
    (l > kappa * epsilon ? ((l + 16) / 116) ** 3 : l / kappa) * D50_WHITE[1],
    (f2 ** 3 > epsilon ? f2 ** 3 : (116 * f2 - 16) / kappa) * D50_WHITE[2],
  ];
  return xyzD65ToSrgb(multiply(D50_TO_D65, xyz));
}

function oklabToSrgb(l: number, a: number, b: number): Rgb {
  const lms = multiply(OKLAB_TO_LMS, [l, a, b]).map((c) => c ** 3) as Vec3;
  return xyzD65ToSrgb(multiply(LMS_TO_XYZ_D65, lms));
}

/** §7.1 hsl to sRGB, with saturation and lightness in 0–1. */
function hslToSrgb(h: number, s: number, l: number): Rgb {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

/** §8.1 hwb to sRGB, with whiteness and blackness in 0–1. */
function hwbToSrgb(h: number, w: number, b: number): Rgb {
  if (w + b >= 1) {
    const gray = w / (w + b);
    return [gray, gray, gray];
  }
  return hslToSrgb(h, 1, 0.5).map((c) => c * (1 - w - b) + w) as Rgb;
}

const HUE_UNITS: Record<string, number> = { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 };

/** A hue in degrees, wrapped to 0–360; `none` is 0. */
function parseHue(token: string): number | null {
  if (token === 'none') return 0;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/.exec(token);
  if (match?.[1] === undefined) return null;
  const degrees = Number(match[1]) * (HUE_UNITS[match[2] ?? 'deg'] ?? 1);
  if (!Number.isFinite(degrees)) return null;
  return ((degrees % 360) + 360) % 360;
}

/** A component that is a number or a percentage (100% = `percentScale`); `none` is 0. */
const parseComponent = (token: string, percentScale: number): number | null =>
  token === 'none' ? 0 : parseNumberOrPercent(token, percentScale);

const polarToCartesian = (c: number, h: number): [number, number] => [
  c * Math.cos((h * Math.PI) / 180),
  c * Math.sin((h * Math.PI) / 180),
];

const FUNCTION_PATTERN = /^(hsla?|hwb|lab|lch|oklab|oklch)\((.*)\)$/;

/**
 * Parses `hsl()`, `hsla()`, `hwb()`, `lab()`, `lch()`, `oklab()` or `oklch()` (already trimmed and
 * lowercased) to sRGB channels clamped to 0–1, or `null` if malformed or fully transparent.
 */
export function parseColorFunction(css: string): Rgb | null {
  const match = FUNCTION_PATTERN.exec(css);
  const name = match?.[1];
  const inner = match?.[2];
  if (name === undefined || inner === undefined) return null;
  const isHsl = name === 'hsl' || name === 'hsla';
  const args = splitColorArgs(inner, isHsl);
  if (args === null) return null;
  if (args.alpha !== null) {
    const alpha = args.alpha === 'none' ? 0 : parseAlpha(args.alpha);
    if (alpha === null || alpha === 0) return null;
  }
  const [p0, p1, p2] = args.parts;
  const rgb = convert(name, p0, p1, p2);
  return rgb === null ? null : (rgb.map(clamp01) as Rgb);
}

function convert(name: string, p0: string, p1: string, p2: string): Rgb | null {
  switch (name) {
    case 'hsl':
    case 'hsla':
    case 'hwb': {
      const h = parseHue(p0);
      const x = parseComponent(p1, 100);
      const y = parseComponent(p2, 100);
      if (h === null || x === null || y === null) return null;
      const [s, l] = [clamp01(x / 100), clamp01(y / 100)];
      return name === 'hwb' ? hwbToSrgb(h, s, l) : hslToSrgb(h, s, l);
    }
    case 'lab':
    case 'oklab': {
      const isOk = name === 'oklab';
      const l = parseComponent(p0, isOk ? 1 : 100);
      const a = parseComponent(p1, isOk ? 0.4 : 125);
      const b = parseComponent(p2, isOk ? 0.4 : 125);
      if (l === null || a === null || b === null) return null;
      return isOk
        ? oklabToSrgb(Math.min(1, Math.max(0, l)), a, b)
        : labToSrgb(Math.min(100, Math.max(0, l)), a, b);
    }
    case 'lch':
    case 'oklch': {
      const isOk = name === 'oklch';
      const l = parseComponent(p0, isOk ? 1 : 100);
      const c = parseComponent(p1, isOk ? 0.4 : 150);
      const h = parseHue(p2);
      if (l === null || c === null || h === null) return null;
      const [a, b] = polarToCartesian(Math.max(0, c), h);
      return isOk
        ? oklabToSrgb(Math.min(1, Math.max(0, l)), a, b)
        : labToSrgb(Math.min(100, Math.max(0, l)), a, b);
    }
    default:
      return null;
  }
}
