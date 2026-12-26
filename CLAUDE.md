# Flightroom 3.x

Tauri 2 app: Rust in `src-tauri/`, React in `src/`. `README.md` maps the code and
explains each tab. It used to be GearCheck, so old names such as the `gearcheck-v1`
storage key are still live and hold people's data.

3.x gets fixes only (crashes, colour). New features go into Flightroom 4.0, the
all-Rust rebuild in subtlemoon/flightroom-4, which copies this repo's shaders and
is checked against this app's rendering.

## Commands

- `npm test`; one file: `npx vitest run src/develop/lift.test.js`
- `npm run test:rust`. On Linux it needs
  `apt-get install libgtk-3-dev libwebkit2gtk-4.1-dev libsoup-3.0-dev`.
- `npm run build` for the window alone. The Windows installer is built by CI.

## Finding code

Use graphify to find where something lives or what it touches:
`graphify query "<question>"`, `graphify explain "<name>"`, `graphify path "<A>" "<B>"`.
Then read the lines it names. Grep is for exact text. The graph is in `graphify-out/`
(gitignored). Run `graphify update .` to build it, or to refresh it after code
changes; it takes seconds and no tokens. If the command is missing:
`uv tool install graphifyy`.

## Releases

- A push to `main` publishes a release when the version in `package.json` has none
  yet, and every installed copy then updates itself. Real client work runs on it.
- A release bumps the version in `package.json`, `package-lock.json` (two places),
  `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`. Fix = patch, feature = minor.
- Every push on any branch starts a Windows build. Put `[skip ci]` in the head
  commit of work that doesn't need one. Keep it out of the commit that lands a
  release on `main`, squashed messages included, or nothing is published.
- A new major version is opt-in: people on the older one are told about it, and it
  is never downloaded or installed for them.
- `catalog.json` and `news.json` are read live from `main`, so gear and news changes
  need no version bump. After editing `src/data/`, run `npm run catalog`.

## Easy to get wrong

- Edit the GLSL (`src/develop/shaders.js`, `compose-shaders.js`), never
  `src/develop/gpu/wgsl.gen.js`. Regenerate that with `node tools/wgsl.mjs`
  (needs `cargo install naga-cli`).
- The main Develop shader is at WebGPU's limit of 16 samplers. Pack new lookup data
  into an existing texture, as `looks.js` does.
- The tone, colour and Glow constants were fitted to real Lightroom exports. Read
  `tools/lr-tone.md` or `tools/glow-fit.md` before changing one, and check the
  change against exports: matching Lightroom exactly is the goal.
- Edits go to the `.xmp` sidecar, never into the RAW. Lightroom's settings use its
  own `crs:` names; anything Lightroom doesn't have uses `fr:`.
- Cache and preload sizes are deliberate. Fix leaks, not budgets.
