// tools/brand/make-eos-brand.cjs - makes Eos's three brand pictures from its mark.
//
// The mark is a sun rising behind two panels (teal and violet): a square .png whose background is
// already see-through. An app needs three pictures in apps/suite/public/brand/ (see CLAUDE.md, "A new
// app needs three pictures"):
//   icons/eos.png    192x192, see-through: the mark alone
//   cutouts/eos.png  1600x680, see-through: the mark and the name, for the corner of the header
//   eos.png          2560x300: the mark and the name on a dark band
//
// The picture must come with its background already see-through (an "alpha channel"): this file
// only trims the empty room around the mark. (The mark before this one was a .jpg on a hazy
// background, cleared by colour; and before that a drawn stand-in. Both are in git's history.)
//
// Run from apps/suite (so Node finds the "sharp" package):  node ../../tools/brand/make-eos-brand.cjs <mark.png>

const path = require('path');
const sharp = require(path.join(process.cwd(), 'node_modules', 'sharp'));

const source = process.argv[2];
if (!source) throw new Error('Give the path of the mark picture.');
const out = path.join(process.cwd(), 'public', 'brand');
const NAME = 'EOS';

/** The mark, with the empty room around it trimmed off. */
async function mark() {
  const { data, info } = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let clearPixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 8) clearPixels++;
    // Lift the dark halves of the panels a little: on the app's dark header they would otherwise sink into it.
    for (let c = 0; c < 3; c++) data[i + c] = Math.min(255, data[i + c] * 1.15 + 10);
  }
  if (clearPixels < data.length / 16) throw new Error('This picture has no see-through background. Give a .png whose background is already clear.');
  // Trim the clear border, so the mark fills the room it is given.
  return sharp(data, { raw: info }).png().toBuffer().then((png) => sharp(png).trim({ threshold: 20 }).png().toBuffer());
}

/** The name in thin, widely spaced capitals, like the other apps' marks. */
const nameSvg = (width, height, size, spacing) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
     <text x="0" y="${height / 2}" dominant-baseline="central" font-family="Segoe UI Light, Segoe UI, Helvetica, Arial, sans-serif"
       font-weight="200" font-size="${size}" letter-spacing="${spacing}" fill="#f6e9e4">${NAME}</text>
   </svg>`,
);

(async () => {
  const sun = await mark();
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };

  await sharp(sun).resize(176, 176, { fit: 'contain', background: clear }).extend({ top: 8, bottom: 8, left: 8, right: 8, background: clear }).png().toFile(path.join(out, 'icons', 'eos.png'));

  const cutoutSun = await sharp(sun).resize({ height: 600 }).toBuffer();
  const sunWidth = (await sharp(cutoutSun).metadata()).width;
  // The mark and the name are laid out first, then trimmed to exactly what was drawn.
  const strip = await sharp({ create: { width: 1600, height: 680, channels: 4, background: clear } })
    .composite([
      { input: cutoutSun, left: 10, top: 40 },
      { input: nameSvg(1600 - sunWidth - 70, 680, 150, 40), left: sunWidth + 70, top: 0 },
    ])
    .png().toBuffer();
  const drawn = await sharp(strip).trim({ threshold: 20 }).toBuffer({ resolveWithObject: true });
  // The header shows this picture in its top right corner. "EOS" is a short name, so the mark and
  // name are much narrower than the 1600 pixel picture: placed at the left they sat far from the
  // corner, with empty room to their right. They go against the RIGHT instead, ending where the
  // other apps' names end (about 1460).
  const END = 1460;
  await sharp({ create: { width: 1600, height: 680, channels: 4, background: clear } })
    .composite([{ input: drawn.data, left: END - drawn.info.width, top: Math.round((680 - drawn.info.height) / 2) }])
    .png().toFile(path.join(out, 'cutouts', 'eos.png'));

  const bandSun = await sharp(sun).resize({ height: 250 }).toBuffer();
  const bandWidth = (await sharp(bandSun).metadata()).width;
  const nameWidth = 380;
  const start = Math.round((2560 - bandWidth - 50 - nameWidth) / 2);
  const band = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="300">
       <defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#1d1512"/><stop offset="1" stop-color="#060505"/></radialGradient></defs>
       <rect width="2560" height="300" fill="url(#g)"/>
     </svg>`,
  );
  await sharp(band)
    .composite([
      { input: bandSun, left: start, top: 25 },
      { input: nameSvg(nameWidth, 300, 104, 30), left: start + bandWidth + 50, top: 0 },
    ])
    .png().toFile(path.join(out, 'eos.png'));
  console.log('Made icons/eos.png, cutouts/eos.png and eos.png');
})();
