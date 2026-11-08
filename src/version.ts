// ── App version + release notes ─────────────────────────────────────────────────
// Single source of truth for the version shown across the UI. On each release, bump
// APP_VERSION and prepend a CHANGELOG entry. The changelog dialog pops up the first
// time a user loads a version newer than the one they last saw (tracked in
// localStorage under LAST_VERSION_KEY), then records the new version.

export const APP_VERSION = '0.1.8';

// localStorage key holding the last version the user has been shown the changelog for.
export const LAST_VERSION_KEY = 'splice_last_version';

export interface ChangelogEntry {
  version: string;
  date: string; // ISO date (YYYY-MM-DD); display-formatted in the dialog
  title?: string; // optional one-line headline for the release
  changes: string[];
}

// Most recent first — the dialog renders them in this order. Add a new entry (and bump
// APP_VERSION) on each release; the changelog pops up for users on an older version.
export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.1.8',
    date: '2026-11-08',
    title: 'Media transforms, smarter exports and timeline editing',
    changes: [
      'Move, resize, rotate and flip video and images directly in the preview, with edge and center snapping while moving or scaling, keyboard nudging, and undoable gestures. Use precise position, scale and rotation fields, linked or independent scaling, and Fit, Fill and Center presets.',
      'Pixel rulers along the preview canvas show project coordinates and follow the pointer, with matching alignment on desktop and mobile.',
      'Improved pitch-preserving audio at 0.1× and 0.2× speed to reduce repeated pulses and stuttering. Very slow audio uses more accurate processing and can take longer to prepare.',
      'Choose custom canvas dimensions or match a source from project and export settings. Transformed video and still-image layers keep the same framing in preview and export.',
      'Timeline moves, trims, blade cuts, scrubbing and media drops now snap to clip edges across tracks as well as markers and the playhead. Hold Alt to bypass snapping.',
      'Choose separate markers as loop start and end, including distant markers. IN/OUT badges, offscreen endpoint buttons and a pending-selection hint help manage the range; marker menus and the editor share a color picker.',
      'Refresh or reopen a project without re-importing media when browser permissions allow. Supported browsers remember references to the original files without storing duplicate media; unavailable files fall back to the relink prompt.',
      'Chrome’s media picker filters to supported formats, and relinking can request access to saved files again after browser permissions expire.',
      'Audio controls are disabled for clips without audio. Track badges, tooltips and preview labels are clearer and more consistent.',
      'Imported video becomes editable while its audio is still preparing. Playback and export wait for the required sound, removing media cancels pending work, and audio and waveform caching use less memory.',
      'Exports automatically copy compatible source video or audio when possible, including keeping video unchanged while processing audio edits. Eligible video sequences can encode without canvas compositing, and native exports process audio in small windows.',
      'Save exports directly to disk where supported, with buffered downloads as a fallback. Export setup checks encoder support automatically, shows estimated size and time, and provides selectable logs with a Copy Log button.',
      'Rename projects inline in the project list, with Enter to save, Escape to cancel, and validation beside the name.'
    ]
  },
  {
    version: '0.1.7',
    date: '2026-11-07',
    title: 'A clearer workspace and faster, smoother playback',
    changes: [
      'Organized project management and settings, added project renaming and created/updated dates, and moved project import and export into project settings.',
      'Added a shared design system for dialogs, menus, fields and dropdowns, and refreshed the getting started guide, changelog, issue report, shortcuts and export dialog.',
      'Improved timeline editing with split audio tracks, automatic reuse of available audio tracks, independent left/right channel levels, and clearer timecode and clip properties.',
      'Playback now prepares audio in small continuous windows and ahead of the playhead. Selecting clips no longer interrupts playback; stacked tracks, seeks, edits and cancellation stay in sync.',
      'Export size now appears as one sample-based estimate. Added checks for stacked tracks, playback windows, selection, export and audio edge cases.'
    ]
  },
  {
    version: '0.1.6',
    date: '2026-11-07',
    title: 'Consistent playback, precise markers & finer timeline previews',
    changes: [
      'Hover over the volume control and scroll up to raise playback volume or down to lower it. Steps adapt to gesture size and volume, becoming finer near quiet levels. Hold Shift for 1% adjustments. Volume stays within 0–200% and is remembered between visits.',
      'Previous-marker navigation remembers the last marker jump during playback, so repeated back navigation skips that marker as the playhead advances.',
      'Fixed the timeline scrollbar stopping short at the right edge: ruler labels no longer extend the scroll range during a drag.',
      'Refined preview controls: Step playback speed down or up, click the rate to reset, see progress-bar endpoint times and colored marker ticks, and hover or focus the thicker cursor for elapsed and remaining time. Volume and speed sit together without duplicate timecodes; all playback buttons use consistent Lucide icons and equal dimensions on desktop and mobile.',
      'Clearer marker loops: The marker-loop button becomes an exit button, with range times and start/end navigation shown only in the preview. Preview navigation and progress follow the active loop.',
      'Timeline filmstrips: Zooming in keeps video tiles at a fixed size and refines only the visible area and nearby tiles. Rapid zoom changes discard outdated requests and retain decoded images until replacements are ready, with bounded caching and limited decoding concurrency. Still images repeat without stretching.',
      'Marker precision & colors: Corrected the cut guide’s border offset so it aligns with markers. Red is reserved for the playhead and editing actions; older red markers become blue.',
      'Selected-range export: Choose Export selected marker range to trim video and audio to the marker boundaries, with matching duration and size estimates.',
      'Playback preparation feedback: A loading indicator appears for slower playback or speed preparation and clears on completion or cancellation, while existing audio caching is reused.',
      'Bounded timeline zoom: Zooming out stops with a small amount of room after the timeline, keeping media from collapsing into a tiny strip.'
    ]
  },
  {
    version: '0.1.5',
    date: '2026-11-07',
    title: 'Marker section loops & cross-browser timeline scrollbars',
    changes: [
      'Marker navigation & section loops: Use the previous/next marker buttons and LOOP SECTION to preview the section between markers. The highlighted loop follows marker moves; CLEAR RANGE returns to whole-timeline playback.',
      'Automatic marker colors: New markers use different colors from the palette, preferring unused colors while preserving your manual choices.',
      'Multi-clip marker snapping: Drag selected clips together and snap their edges to markers, the playhead, and clip boundaries while preserving their spacing. Hold Alt to bypass snapping.',
      'Cross-browser timeline scrollbars: Custom horizontal and vertical controls now work in Firefox and Chromium, with draggable thumbs, track clicks, and keyboard navigation.',
      'Reopen release notes: Choose What’s new from the top-right ⋯ menu at any time.'
    ]
  },
  {
    version: '0.1.4',
    date: '2026-11-06',
    title: 'Audio pitch control, delete tool, automatic export sampling & timeline markers',
    changes: [
      'Audio speed & independent pitch control: Integrated high-quality time-stretching in a dedicated worker, letting you change clip speed with pitch correction or adjust pitch from -12 to +12 semitones.',
      'Dedicated Delete tool: Added a toolbar DELETE cursor tool with gap-preserving gestures (Shift-click or Alt/Shift+Del keeps the gap, plain click ripple-deletes) and touch release safeguards.',
      'Cancelable trim & blade cut polish: Press Escape during an active trim to cancel and restore original clip geometry without polluting undo history, with playhead-snapped blade cutting.',
      'Fixed ripple insertion: Oversized clip drops, drags, and clipboard pastes now shift downstream clips cleanly without drift or shift accumulation.',
      'Playback & project stability: Added project JSON schema validation to guard against corrupt .splice files, and eliminated audio/video desync and lockups during rapid seeks.',
      'Automatic export size sampling: Instant upfront size estimation on dialog open with automatic content-aware windowed sample encoding, displaying "Computing..." while loading with instant cancellation on setting changes.',
      'Timeline markers & hotkeys: Drop markers at playhead with M, jump between them with Shift+M and ⌘/⌥+Shift+M, delete with ⌥M, drag flags with snapping to cuts and playhead, and customize labels and colors in the marker editor dialog.',
      'Custom thicker timeline scrollbar: Upgraded timeline scrollbar to a 14px brutalist bar with inset hover/active thumbs and a 48px minimum size to prevent thumb collapse at deep zoom levels.'
    ]
  },
  {
    version: '0.1.3',
    date: '2026-06-16',
    title: 'Friendlier on phones — touch menus, landscape support & a tidier top bar',
    changes: [
      'Long-press a clip, a track header, or empty timeline space to open its menu — the touch equivalent of right-click, so track rename / mute / reorder / add / remove are now reachable without a mouse.',
      'On touch, a one-finger drag along the ruler scrubs the playhead.',
      'Landscape phones now get the mobile editor layout (they previously fell back to the cramped desktop one), with slimmed top and tab bars to reclaim vertical space.',
      'Reworked the top bar: the Splice wordmark and current project sit on the left, with secondary actions (shortcuts, guide, report) tucked into a “⋯ More” menu.',
      'Project Settings now scrolls on short screens instead of running off the bottom, and long asset names in Properties wrap instead of being clipped.',
      'Shorter, clearer welcome screen, with a note that Splice is built for desktop but usable on mobile.'
    ]
  },
  {
    version: '0.1.2',
    date: '2026-06-10',
    title: 'Real timeline previews + faster, more reliable export',
    changes: [
      'Timeline clips now show what they actually contain — real audio waveforms drawn from the decoded sound, and a strip of real video thumbnails instead of a placeholder texture.',
      'Audio waveforms sharpen as you zoom in, resolving finer detail the closer you look.',
      'Low-power devices automatically get a single poster frame per video clip instead of a full thumbnail strip, to keep things smooth.',
      'Video clips show a “decoding frames…” indicator while their thumbnails are being generated (e.g. after relinking a reopened project).',
      'Export no longer wastes a full render pass before falling back: it validates the audio encoder up front, so a browser that rejects native AAC switches to the working path immediately instead of after encoding every frame.',
      'Added a small version chip next to the logo that opens this changelog.'
    ]
  },
  {
    version: '0.1.1',
    date: '2026-06-10',
    title: 'Massive preview & export performance improvements',
    changes: [
      'Preview playback is dramatically faster and smoother — frames now decode ahead of the playhead instead of one at a time, so even large / high-resolution sources play at full frame rate.',
      'Export is faster and more reliable: it stays on the fast hardware H.264 path and automatically falls back to a built-in AAC encoder when the browser rejects native AAC (which previously dropped exports onto a slow path).',
      'Move the playhead during playback — click or drag the timeline cursor while playing and it keeps going from the new spot.',
      'Smoother, steadier export time-remaining estimate.',
      'Fixed a black preview and muted audio after leaving the tab and coming back.',
      'Fixed preview flicker on some videos (e.g. MKV).'
    ]
  },
  {
    version: '0.1.0',
    date: '2026-06-08',
    title: 'First release',
    changes: [
      'Local-only editor — import video, audio and images and build a multi-track timeline; nothing leaves your browser.',
      'Trim, split, ripple-delete, speed and gain, with full undo/redo.',
      'In-browser H.264/AAC MP4 and WebM export, plus ⚡ Fast Remux for compatible clips (no re-encode).',
      'Per-project autosave, a project switcher, and portable .splice project files.',
      'Reopening a project prompts you to relink its media — re-import several files at once and they rebind to the matching clips by filename.',
      'New Project dialog (start blank or open a .splice file), in-app issue reporting, and timecode fields for precise clip start / duration / end.'
    ]
  }
];

// Compare dot-separated numeric versions. Returns true when `a` is strictly newer
// than `b`. Missing/short parts count as 0 (so "1.1" < "1.1.1").
export function isNewerVersion(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}
