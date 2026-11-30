// tools/brand/make-aether-brand.cjs - makes Aether's three brand pictures from its mark.
//
// A STAND-IN mark (2026-11-29), drawn here as SVG, until the real one is supplied: three arcs
// of washed green and blue light, like an aurora, and across the top the straight "handle" with
// a dot at each end that a vector program shows on a curve. To use a real mark instead, give its
// .png (background already see-through) as the first argument.
//
//   icons/aether.png    192x192, see-through: the mark alone
//   cutouts/aether.png  1600x680, see-through: the mark and the name, for the corner of the header
//   aether.png          2560x300: the mark and the name on a dark band
//
// Run from apps/suite (so Node finds the "sharp" package):  node ../../tools/brand/make-aether-brand.cjs [mark.png]
// Afterwards raise BRAND_VERSION in apps/suite/core/shell/AppBanner.tsx, or browsers keep the old pictures.

const path = require('path');
const sharp = require(path.join(process.cwd(), 'node_modules', 'sharp'));

const source = process.argv[2];
const out = path.join(process.cwd(), 'public', 'brand');
const NAME = 'AETHER';

// One arc: a curve from the bottom left, over a peak, to the bottom right.
const arc = (left, right, pull) => `M${left} 500 Q300 ${pull} ${right} 500`;
const ARCS = [
  { d: arc(96, 504, -290), width: 44, paint: 'url(#outer)' },
  { d: arc(166, 434, -100), width: 30, paint: 'url(#middle)' },
  { d: arc(228, 372, 90), width: 18, paint: 'url(#inner)' },
];
const DRAWN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="1200" height="1200">
  <defs>
    <linearGradient id="outer" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9df0c6"/><stop offset="0.55" stop-color="#6fd3c8"/><stop offset="1" stop-color="#7aa9ee"/></linearGradient>
    <linearGradient id="middle" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fc4f5"/><stop offset="1" stop-color="#a6f2d2"/></linearGradient>
    <linearGradient id="inner" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#d6fbe9"/><stop offset="1" stop-color="#b9d8fb"/></linearGradient>
    <!-- An aurora fades toward the ground: so do the arcs. -->
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.45" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0.12"/></linearGradient>
    <mask id="ground"><rect width="600" height="600" fill="url(#fade)"/></mask>
    <filter id="glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="16"/></filter>
  </defs>
  <g mask="url(#ground)" fill="none" stroke-linecap="round">
    <g filter="url(#glow)" opacity="0.55">${ARCS.map((a) => `<path d="${a.d}" stroke="${a.paint}" stroke-width="${a.width + 14}"/>`).join('')}</g>
    ${ARCS.map((a) => `<path d="${a.d}" stroke="${a.paint}" stroke-width="${a.width}"/>`).join('')}
  </g>
  <!-- The handle of the outer curve, as a vector program draws it. -->
  <line x1="176" y1="62" x2="424" y2="62" stroke="#e9fbf4" stroke-width="5" stroke-linecap="round"/>
  <circle cx="176" cy="62" r="15" fill="#0c1716" stroke="#e9fbf4" stroke-width="6"/>
  <circle cx="424" cy="62" r="15" fill="#0c1716" stroke="#e9fbf4" stroke-width="6"/>
  <rect x="284" y="46" width="32" height="32" rx="5" fill="#e9fbf4"/>
</svg>`;

/** The mark, with the empty room around it trimmed off. */
async function mark() {
  const png = await sharp(source || Buffer.from(DRAWN)).ensureAlpha().png().toBuffer();
  const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  let clearPixels = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 8) clearPixels++;
  if (clearPixels < data.length / 64) throw new Error('This picture has no see-through background. Give a .png whose background is already clear.');
  return sharp(png).trim({ threshold: 8 }).png().toBuffer();
}

/** The name in thin, widely spaced capitals, like the other apps' marks. */
const nameSvg = (width, height, size, spacing) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
     <text x="0" y="${height / 2}" dominant-baseline="central" font-family="Segoe UI Light, Segoe UI, Helvetica, Arial, sans-serif"
       font-weight="200" font-size="${size}" letter-spacing="${spacing}" fill="#e6f7f1">${NAME}</text>
   </svg>`,
);

(async () => {
  const symbol = await mark();
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };

  await sharp(symbol).resize(176, 176, { fit: 'contain', background: clear }).extend({ top: 8, bottom: 8, left: 8, right: 8, background: clear }).png().toFile(path.join(out, 'icons', 'aether.png'));

  const cutoutSymbol = await sharp(symbol).resize({ height: 560 }).toBuffer();
  const symbolWidth = (await sharp(cutoutSymbol).metadata()).width;
  // The mark and the name are laid out first, then trimmed to exactly what was drawn.
  const strip = await sharp({ create: { width: 1600, height: 680, channels: 4, background: clear } })
    .composite([
      { input: cutoutSymbol, left: 10, top: 60 },
      { input: nameSvg(1600 - symbolWidth - 70, 680, 150, 40), left: symbolWidth + 70, top: 0 },
    ])
    .png().toBuffer();
  const drawn = await sharp(strip).trim({ threshold: 8 }).toBuffer({ resolveWithObject: true });
  // Against the RIGHT, ending where the other apps' names end (the header shows this picture in
  // its top right corner; see make-eos-brand.cjs).
  const END = 1460;
  await sharp({ create: { width: 1600, height: 680, channels: 4, background: clear } })
    .composite([{ input: drawn.data, left: Math.max(0, END - drawn.info.width), top: Math.round((680 - drawn.info.height) / 2) }])
    .png().toFile(path.join(out, 'cutouts', 'aether.png'));

  const bandSymbol = await sharp(symbol).resize({ height: 240 }).toBuffer();
  const bandWidth = (await sharp(bandSymbol).metadata()).width;
  const nameWidth = 640;
  const start = Math.round((2560 - bandWidth - 50 - nameWidth) / 2);
  const band = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="300">
       <defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#12211f"/><stop offset="1" stop-color="#050807"/></radialGradient></defs>
       <rect width="2560" height="300" fill="url(#g)"/>
     </svg>`,
  );
  await sharp(band)
    .composite([
      { input: bandSymbol, left: start, top: 30 },
      { input: nameSvg(nameWidth, 300, 104, 30), left: start + bandWidth + 50, top: 0 },
    ])
    .png().toFile(path.join(out, 'aether.png'));
  console.log('Made icons/aether.png, cutouts/aether.png and aether.png');
})();
