# Splice design system

Shared primitives live in `src/styles/design-system.css`. Page layout and editor geometry live in `src/styles/global.css`; components should add only layout-specific styles.

- Use semantic colors (`--surface`, `--ink`, `--muted`, `--divider`, `--hover`, `--danger`) so light, dark and system themes stay consistent.
- Use the shared spacing, border, control-height and typography tokens. Keep square corners and the existing Plex font pairing.
- Use `.btn` for actions, `.btn--solid` for the primary action, and Lucide icons with fixed sizes. Icons align through flex layouts, never text baselines.
- Use `.project-dialog`, `.shortcuts-head`, `.project-dialog-body`, `.project-section` and `.project-dialog-footer` for settings and management dialogs. Scroll the body; keep headers and footers visible.
- Use `.project-field`, `.project-field-label`, `.project-field-input` for form rows. Field labels stack on narrow screens.
- Use `src/components/ui/Select.svelte` for selectable values. Supply a visible label, string value, options and an `onchange` callback. It handles selection, Arrow/Home/End navigation, typeahead, Escape, Tab, focus and viewport placement. Native popovers put options above scrolling dialogs without clipping.
- Use `.ds-menu` and `.ds-menu-item` for menu surfaces and rows. Keep icons on the left, labels aligned, and shortcuts or selection marks on the right. Use disabled and selected states from the shared primitives.
- Preserve visible keyboard focus. Never communicate selected, disabled or destructive states by icon shape alone.

Existing export fields share `ExportSettingsFields.svelte` between Project Settings and Export; extend this component when adding output settings.

Dialog titles use `--font-size-dialog-title` (16px); visible form labels use `--font-size-label` (12px) and the main ink color. Keep secondary hints quieter without dimming the field name. Use `.selectable` for content people may want to copy. Draggable controls may disable text selection; media names, readouts, help and diagnostics should remain selectable.
