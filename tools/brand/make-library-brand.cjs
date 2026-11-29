// tools/brand/make-library-brand.cjs - makes the Library's three brand pictures from its mark.
//
// The mark is a glass book on a black background (a square .jpg). An app needs three pictures in
// apps/suite/public/brand/ (see CLAUDE.md, "A new app needs three pictures"):
//   icons/library.png    192x192, see-through: the mark alone
//   cutouts/library.png  1600x680, see-through: the mark and the name, for the corner of the header
//   library.png          2560x300: the mark and the name on a dark band
// "See-through" is made from brightness: black becomes clear, the glowing glass stays.
//
// Run from apps/suite (so Node finds the "sharp" package):  node ../../tools/brand/make-library-brand.cjs <mark.jpg>

const path = require('path');
const sharp = require(path.join(process.cwd(), 'node_modules', 'sharp'));

const source = process.argv[2];
if (!source) throw new Error('Give the path of the mark picture.');
const out = path.join(process.cwd(), 'public', 'brand');
// Where the book sits in the 1920x1920 picture (the corner flare is left outside).
const BOOK = { left: 240, top: 360, width: 1470, height: 1220 };
const NAME = 'LIBRARY';

/** The book with the black background turned clear. */
async function mark() {
  const { data, info } = await sharp(source).extract(BOOK).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    const bright = Math.max(data[i], data[i + 1], data[i + 2]);
    // Below a faint glow: clear. Above it the glass comes in quickly, so thin lines stay readable.
    const alpha = Math.max(0, Math.min(255, (bright - 14) * 3.2));
    data[i + 3] = alpha;
    // Lift the colour a little: on a clear background the dim parts would otherwise look grey.
    for (let c = 0; c < 3; c++) data[i + c] = Math.min(255, data[i + c] * 1.25 + 12);
  }
  return sharp(data, { raw: info }).png().toBuffer();
}

/** The name in thin, widely spaced capitals, like the other apps' marks. */
const nameSvg = (width, height, size, spacing) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
     <text x="0" y="${height / 2}" dominant-baseline="central" font-family="Segoe UI Light, Segoe UI, Helvetica, Arial, sans-serif"
       font-weight="200" font-size="${size}" letter-spacing="${spacing}" fill="#e9eef2">${NAME}</text>
   </svg>`,
);

(async () => {
  const book = await mark();
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };

  await sharp(book).resize(176, 176, { fit: 'contain', background: clear }).extend({ top: 8, bottom: 8, left: 8, right: 8, background: clear }).png().toFile(path.join(out, 'icons', 'library.png'));

  const cutoutBook = await sharp(book).resize({ height: 600 }).toBuffer();
  const bookWidth = (await sharp(cutoutBook).metadata()).width;
  await sharp({ create: { width: 1600, height: 680, channels: 4, background: clear } })
    .composite([
      { input: cutoutBook, left: 10, top: 40 },
      { input: nameSvg(1600 - bookWidth - 50, 680, 118, 26), left: bookWidth + 50, top: 0 },
    ])
    .png().toFile(path.join(out, 'cutouts', 'library.png'));

  const bandBook = await sharp(book).resize({ height: 250 }).toBuffer();
  const bandWidth = (await sharp(bandBook).metadata()).width;
  const nameWidth = 640;
  const start = Math.round((2560 - bandWidth - 50 - nameWidth) / 2);
  const band = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="300">
       <defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#141a1d"/><stop offset="1" stop-color="#040506"/></radialGradient></defs>
       <rect width="2560" height="300" fill="url(#g)"/>
     </svg>`,
  );
  await sharp(band)
    .composite([
      { input: bandBook, left: start, top: 25 },
      { input: nameSvg(nameWidth, 300, 96, 22), left: start + bandWidth + 50, top: 0 },
    ])
    .png().toFile(path.join(out, 'library.png'));
  console.log('Made icons/library.png, cutouts/library.png and library.png');
})();
