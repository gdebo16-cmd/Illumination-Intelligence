# Locked banners and icons

These are the Artemis marks Gabriel locked for Illumination Intelligence. `suite-sheet.jpg` is the contact sheet for the first five; Aegis, Refract and Astra were added from `Illumination_Assets.zip` (folder `Logos_Banners_Icons`).

| Brand | Banner (symbol + name, 2560×300) | Icon (symbol only, see-through, 192×192) |
| --- | --- | --- |
| Lumen | `lumen.png` | `icons/lumen.png` |
| Umbra | `umbra.png` | `icons/umbra.png` |
| Prism | `prism.png` | `icons/prism.png` |
| Eclipse | `eclipse.png` | `icons/eclipse.png` |
| Halo | `halo.png` | `icons/halo.png` |
| Aegis | `aegis.png` | `icons/aegis.png` |
| Refract | `refract.png` | `icons/refract.png` |
| Astra | `astra.png` | `icons/astra.png` |
| Aria | `aria.png` | `icons/aria.png` |
| Eos | `eos.png` | `icons/eos.png` |
| Library | `library.png` | `icons/library.png` |

The suite serves these at `/brand/<name>.png` and `/brand/icons/<name>.png`. `config/apps.ts` points each app at its banner and icon by its id, so the file name must match the app's id.

In the asset pack the banner is `<name>/banner-web.png` and the icon is `<name>/icons/icon-192.png`.

The Library's three pictures (banner, icon, and the header mark in `cutouts/`) were made on 2026-11-29 from the supplied mark, a glass book on black, with `tools/brand/make-library-brand.cjs`: the black is turned see-through and the name is set beside the book in thin capitals.

Eos's three pictures are a STAND-IN, drawn on 2026-11-29 by `tools/brand/make-eos-brand.cjs` (a sun rising over two regions of a drawing board, in rose and gold). No mark was supplied for Eos. When there is one, replace `eos.png`, `icons/eos.png` and `cutouts/eos.png`.

Aria's banner and icon were made on 2026-11-29 from the supplied Aria mark (a silver knot of rings): the icon is the mark alone, and the banner sets it beside the name drawn in thin capitals to match the others.
