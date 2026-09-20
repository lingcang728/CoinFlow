Vendored browser runtime files for the offline desktop build.

| File | Source | SHA256 |
| --- | --- | --- |
| `idb/idb.umd.js` | `idb@8.0.3` — <https://registry.npmjs.org/idb/-/idb-8.0.3.tgz> → `build/umd.js` | `ff4b3763d5b8e7981f606cb3d46df37ac5b7fc1d4b4eca34da129b47219edd59` |
| `chartjs/chart.umd.min.js` | `chart.js@4.5.1` — <https://registry.npmjs.org/chart.js/-/chart.js-4.5.1.tgz> → `dist/chart.umd.min.js` | `48444a82d4edcb5bec0f1965faacdde18d9c17db3063d042abada2f705c9f54a` |
| `xlsx/xlsx.full.min.js` | SheetJS `xlsx@0.20.3` — <https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz> → `package/dist/xlsx.full.min.js` | `cc015130aa8521e7f088f88898eba949ccdcbfb38df0bd129b44b7273c3a6f41` |

Notes:

- SheetJS no longer publishes fixed versions to npm (npm stays at 0.18.5); 0.19.3+ / 0.20.2+ on `cdn.sheetjs.com` fixed CVE-2023-30533 (prototype pollution) and CVE-2024-22363 (ReDoS) respectively. Always source xlsx from the official CDN tarball.
- `npm run build:desktop` / `npm run release:desktop` run `scripts/verify-vendor.js` first, which re-hashes every vendored file against the table above and fails the build on mismatch. Update the table and `VENDOR_PINNED` in that script together when bumping a vendored lib.

These files let `index.html` run in Electron without reaching out to CDN hosts.
