/* TabsBoard — color utilities for theme derivation */
(function (root) {
  function clamp(n) { return Math.max(0, Math.min(255, n)); }

  function hexToRgb(hex) {
    hex = hex.replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
    if (hex.length === 8) hex = hex.slice(0, 6);
    const num = parseInt(hex, 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }

  function rgbToHex({ r, g, b }) {
    return '#' + [r, g, b].map(v => clamp(Math.round(v)).toString(16).padStart(2, '0')).join('');
  }

  // Blend `hex` toward `target` by ratio 0..1
  function mix(hex, target, ratio) {
    const a = hexToRgb(hex), b = hexToRgb(target);
    return rgbToHex({
      r: a.r + (b.r - a.r) * ratio,
      g: a.g + (b.g - a.g) * ratio,
      b: a.b + (b.b - a.b) * ratio
    });
  }

  function lighten(hex, pct) { return mix(hex, '#ffffff', pct / 100); }
  function darken(hex, pct) { return mix(hex, '#000000', pct / 100); }

  function withAlpha(hex, alphaHex) { return hex + alphaHex; }

  function rgbToHsl({ r, g, b }) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l: l * 100 };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return { h: h * 60, s: s * 100, l: l * 100 };
  }
  function hslToRgb({ h, s, l }) {
    h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    return { r: clamp(Math.round((r + m) * 255)), g: clamp(Math.round((g + m) * 255)), b: clamp(Math.round((b + m) * 255)) };
  }
  /* Brightest/most vibrant variant of a hex colour: same hue, saturation
     pushed to 100%, lightness kept within 55-65% so it stays vivid yet
     readable on both dark and light surfaces. Null for invalid input. */
  function vibrant(hex) {
    if (typeof hex !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex.trim())) return null;
    const { h, s, l } = rgbToHsl(hexToRgb(hex.trim()));
    const light = Math.max(55, Math.min(65, l));
    // Greys have no hue to saturate (would otherwise turn red): just lift
    // them into the same lightness band.
    if (s < 5) return rgbToHex(hslToRgb({ h: 0, s: 0, l: light }));
    return rgbToHex(hslToRgb({ h, s: 100, l: light }));
  }
  /* Overwrite every paint colour in an SVG string (stroke/fill/stop-color/
     color attributes, style declarations, currentColor) with `hex`,
     preserving `none` values. Used so a Lucide SVG pasted for a collection
     icon adopts the collection's colour instead of its copied one. */
  function recolorSvg(svg, hex) {
    if (typeof svg !== 'string' || !hex) return svg;
    const keepNone = v => /^(none|inherit|initial|unset)$/i.test(String(v).trim());
    let out = svg.replace(/\b(stroke|fill)\s*:\s*([^;"'}]+)/gi, (m, a, v) => keepNone(v) ? m : a + ':' + hex);
    out = out.replace(/\b(stroke|fill|stop-color|color)\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, a, _q, dq, sq) => keepNone(dq !== undefined ? dq : sq) ? m : a + '="' + hex + '"');
    out = out.replace(/\b(stroke|fill|stop-color|color)\s*=\s*([^\s"'/>]+)/gi, (m, a, v) => keepNone(v) ? m : a + '="' + hex + '"');
    out = out.replace(/currentColor/gi, hex);
    return out;
  }

  function relativeLuminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const [rl, gl, bl] = [r, g, b].map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
  }

  const ColorUtils = { hexToRgb, rgbToHex, mix, lighten, darken, withAlpha, relativeLuminance, rgbToHsl, hslToRgb, vibrant, recolorSvg };
  if (typeof module !== 'undefined') module.exports = ColorUtils;
  root.ColorUtils = ColorUtils;
})(typeof self !== 'undefined' ? self : this);
