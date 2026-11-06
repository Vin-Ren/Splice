# Splice

A minimalist, in-browser video editor for **quick and dirty cuts** — import some clips, trim, arrange, and export, without uploading anything anywhere. Everything runs locally in your browser, and exports are fast.

> Splice is built for speed over polish: simple cuts and assembly, not colour grading or complex effects.

## Why Splice

- **Local-only** — your media never leaves the browser. No accounts, no uploads, no server.
- **Fast renders** — compatible timelines export with **⚡ Fast Remux** (stream-copy, no re-encode), so they finish near-instantly and stay lossless. Everything else uses an in-browser H.264/AAC encoder (WebCodecs + WebAssembly).
- **Real timeline** — multiple video/audio tracks, trim, split, ripple-delete, speed, gain, and full undo/redo.
- **Autosave** — projects persist locally and can be exported as portable `.splice` files.

## Run it

Requires [Node.js](https://nodejs.org) 22 or 24+ and [pnpm](https://pnpm.io).

```bash
pnpm install      # install dependencies
pnpm dev          # start the dev server (prints a localhost URL)
```

Open the printed URL in a modern Chromium-based browser (WebCodecs is required for export).

### Production build

```bash
pnpm build        # bundle to dist/
pnpm preview      # serve the production build locally
```

### Other scripts

```bash
pnpm check        # type-check (svelte-check)
pnpm test         # run unit tests (vitest)
pnpm test:audio   # run Web Audio / encoded-output checks in Chromium
pnpm test:editor  # run timeline insertion, pitch controls and undo checks in Chromium
pnpm test:timeline # run cutting, trimming and navigation checks in Chromium
pnpm test:regressions # run image playback, scrub cancellation and project isolation checks
```

For the browser checks, install Chromium with `pnpm exec playwright install chromium`, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an existing Chromium executable.

## How to use

1. **Import** — click **+ IMPORT** in the left rail (or drag files in) to add video, audio, and images. Select an asset to preview it and see its details in the **Properties** panel.
2. **Build the timeline** — drag assets onto a track; drop on empty space to make a new track. Drag clips to move them, or across tracks to restack. Edges snap to clips and the playhead.
3. **Trim & cut** — drag a clip's edges to trim, or set exact **start / duration / end** (plus speed & gain) in **Properties**. Split at the playhead with **S**, or toggle blade mode (**B**) and click. **Delete** ripple-removes (hold **Alt** to leave a gap).
4. **Play & navigate** — **Space** to play/pause, **J / K / L** to shuttle, **←/→** to step, **Home/End** to jump. Scroll to pan; **Ctrl/⌘+scroll** to zoom; **F** to fit. Press **?** for the full keyboard map.
5. **Export** — the **EXPORT** button renders to MP4 (H.264/AAC) or WebM. In **⚙ Settings** set the resolution/format and an optional fixed sequence length.

Your edit autosaves to the browser. Use **+ NEW** to start a blank project or open a saved `.splice` file. Clearing browser data erases local projects — export a `.splice` file to keep one.

## Built with

[Svelte 5](https://svelte.dev) · [Vite](https://vite.dev) · [TypeScript](https://www.typescriptlang.org) · [mediabunny](https://www.npmjs.com/package/mediabunny) and WebCodecs/WebAssembly for the in-browser media engine.
