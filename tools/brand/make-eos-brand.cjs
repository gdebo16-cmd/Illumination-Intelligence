// tools/brand/make-eos-brand.cjs - makes Eos's three brand pictures.
//
// Unlike the other apps, Eos has no supplied mark yet, so this DRAWS a stand-in: a sun coming up
// over a drawing board's regions (Eos is the dawn), in rose and gold. When a real mark is made,
// replace the three files (or adapt tools/brand/make-library-brand.cjs, which starts from a picture).
// An app needs three pictures in apps/suite/public/brand/ (see CLAUDE.md, "A new app needs three pictures"):
//   icons/eos.png    192x192, see-through: the mark alone
//   cutouts/eos.png  1600x680, see-through: the mark and the name, for the corner of the header
//   eos.png          2560x300: the mark and the name on a dark band
//
// Run from apps/suite (so Node finds the "sharp" package):  node ../../tools/brand/make-eos-brand.cjs

const path = require('path');
const sharp = require(path.join(process.cwd(), 'node_modules', 'sharp'));

const out = path.join(process.cwd(), 'public', 'brand');
const NAME = 'EOS';

/** The mark, drawn on a 1000x1000 square, at any size. */
const markSvg = (size) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 1000 1000">
     <defs>
       <!-- userSpaceOnUse: measured across the whole picture. Measured per shape, a perfectly straight line (no width or no height) gets no colour at all. -->
       <linearGradient id="dawn" gradientUnits="userSpaceOnUse" x1="100" y1="150" x2="900" y2="850">
         <stop offset="0" stop-color="#ffe9f0"/><stop offset="0.45" stop-color="#f78fb3"/><stop offset="1" stop-color="#ffc98b"/>
       </linearGradient>
       <radialGradient id="sun" cx="50%" cy="100%" r="100%">
         <stop offset="0" stop-color="#fff6e6"/><stop offset="0.55" stop-color="#ffc98b"/><stop offset="1" stop-color="#f78fb3"/>
       </radialGradient>
       <filter id="glow" x="-30%" y="-30%" width="160%" height="160%">
         <feGaussianBlur stdDeviation="16" result="b"/>
         <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
       </filter>
       <clipPath id="sky"><rect x="0" y="0" width="1000" height="560"/></clipPath>
     </defs>
     <g filter="url(#glow)" fill="none" stroke="url(#dawn)" stroke-linecap="round" stroke-linejoin="round">
       <!-- the sun, half risen, and its rays -->
       <circle cx="500" cy="560" r="210" fill="url(#sun)" stroke="none" clip-path="url(#sky)"/>
       <g stroke-width="26">
         <path d="M500 250 V160"/><path d="M296 330 L236 262"/><path d="M704 330 L764 262"/>
         <path d="M214 500 L128 474"/><path d="M786 500 L872 474"/>
       </g>
       <!-- the horizon, and under it the drawing board: a sidebar and a main area -->
       <path d="M110 560 H890" stroke-width="30"/>
       <rect x="140" y="640" width="210" height="210" rx="34" stroke-width="26"/>
       <rect x="410" y="640" width="450" height="210" rx="34" stroke-width="26"/>
     </g>
   </svg>`,
);

/** The name in thin, widely spaced capitals, like the other apps' marks. */
const nameSvg = (width, height, size, spacing) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
     <text x="24" y="${height / 2}" dominant-baseline="central" font-family="Segoe UI, Helvetica, Arial, sans-serif"
       font-weight="400" font-size="${size}" letter-spacing="${spacing}" fill="#ffe1ea">${NAME}</text>
   </svg>`,
);

(async () => {
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };

  await sharp(markSvg(192)).png().toFile(path.join(out, 'icons', 'eos.png'));

  const cutoutMark = await sharp(markSvg(640)).png().toBuffer();
  await sharp({ create: { width: 1600, height: 680, channels: 4, background: clear } })
    .composite([
      { input: cutoutMark, left: 20, top: 20 },
      { input: nameSvg(1600 - 640 - 80, 680, 150, 40), left: 640 + 80, top: 0 },
    ])
    .png().toFile(path.join(out, 'cutouts', 'eos.png'));

  const bandMark = await sharp(markSvg(270)).png().toBuffer();
  const nameWidth = 420;
  const start = Math.round((2560 - 270 - 50 - nameWidth) / 2);
  const band = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="300">
       <defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#26131b"/><stop offset="1" stop-color="#0c0609"/></radialGradient></defs>
       <rect width="2560" height="300" fill="url(#g)"/>
     </svg>`,
  );
  await sharp(band)
    .composite([
      { input: bandMark, left: start, top: 15 },
      { input: nameSvg(nameWidth, 300, 96, 26), left: start + 270 + 50, top: 0 },
    ])
    .png().toFile(path.join(out, 'eos.png'));
  console.log('Made icons/eos.png, cutouts/eos.png and eos.png');
})();
