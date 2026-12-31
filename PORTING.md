# Porting and project map

This repository is arranged so the XJ Scan web app can run on any machine and can be imported into [Lovable](https://lovable.dev).

## What Lovable expects

Lovable import currently works from a ZIP (GitHub → Code → Download ZIP), not from Git sync of an existing repository. The ZIP should look like a standard Vite + React + TypeScript + Tailwind project:

- `package.json` at the **repository root**
- `index.html`, `vite.config.ts`, `tsconfig.json`
- app source in `src/`
- static files in `public/`
- no `node_modules/`, no `dist/`, no `.env` files

This repo matches that layout. Extra folders (`firmware/`, `docs/`, `logs/`, and the rest) sit beside the app so the hardware project stays together.

## Import into Lovable

1. Merge or check out the branch that has `package.json` at the root.
2. On GitHub, download the repository as a ZIP. Leave out nothing from the source; do not add `node_modules` or `dist`.
3. In Lovable, open **Import project** → **Upload code** and upload the ZIP.
4. Confirm the preview shows the dark XJ Scan UI and that **Try the demo** works.
5. No API keys, database, or auth secrets are required. If Lovable asks for environment variables, this app does not use any.
6. After import, Lovable may rebuild the project on its current TanStack Start stack. That rewrite is Lovable’s importer, not a requirement of XJ Scan. The behavior to keep is: render `ScanApp`, talk Web Serial to the Nano, and keep demo mode.

If the importer picks up the wrong files, zip only the root app files (`package.json`, lockfile, `index.html`, Vite/TS config, `src/`, `public/`) and import that smaller archive. The other folders are documentation and hardware, not runtime dependencies.

## Project map

| Path | Role |
|---|---|
| `package.json` | Root app scripts and dependencies |
| `index.html` | SPA shell, title, fonts, favicon |
| `vite.config.ts` | Vite + React + Tailwind |
| `src/main.tsx` | Mounts `ScanApp` |
| `src/styles-entry.css` | Imports Tailwind, then `src/styles.css` |
| `src/styles.css` | Dark theme tokens and fonts (Space Grotesk, JetBrains Mono) |
| `src/components/xj/` | XJ Scan UI |
| `src/lib/xj/` | Protocol, session, demo port, Web Serial, drive analysis |
| `src/lib/preview-path-prefix.ts` | Optional path prefix for download links on path-based preview hosts |
| `src/assets/` | Plug photo, wiring SVG, firmware sketches used by the Hookup tab |
| `public/` | Favicon, Open Graph image, printable diag files and zips |
| `firmware/` | Nano sketches |
| `console-monitor/` | Planned dash display, STLs, CC BY-SA license |
| `tools/` | Python CLI tools |
| `docs/` | Protocol and hardware docs |
| `logs/` | Drive CSVs |
| `analysis/` | Fuel-trim notes and scripts |
| `wip/pcm-reader/` | Unfinished PCM reader |

## Key decisions

- The live site is a **client-only SPA**. It is not built with the old Flinger `npm run build` (TanStack Start, Nitro, auth, PGlite, preview bridge).
- Tailwind is imported **before** `src/styles.css`. Reversing that order breaks the styling.
- XJ Scan UI and protocol code (`src/components/xj`, `src/lib/xj`, theme, fonts) is the live app code. Template scaffolding the live app does not need was left out of the root project.
- `preview-path-prefix.ts` stays because Hookup and Console Monitor download links call `previewPathPrefix`. The TanStack router rewrite helpers from the Flinger template were removed.
- Public diag files come from the old `web-app/public` tree, minus Flinger PWA assets under `public/__grok/`.
- The Flinger/app-builder source is preserved on git tag `legacy-flinger-web-app`, not as a second `package.json` in the tree. A nested package file would confuse Lovable’s root-app detection.
- No backend, env vars, database, or auth are required to run or deploy the app.
- No secrets belong in this repository. The live app has none.

## Local commands

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run preview
```

`npm test` runs the XJ driver and gear-learn tests.
