<script lang="ts">
  import Select from './ui/Select.svelte';
  import { ui } from '../state/ui.svelte.js';
  import { project, doc, assets, exportProjectJSON } from '../state/document.svelte.js';
  import { fileStore } from '../engine/mediaStore.js';
  import { getTimelineEnd } from '../state/ui.svelte.js';
  import { APP_VERSION } from '../version.js';
  import { feedback } from '../feedback/index.js';
  import { X, CircleCheck, TriangleAlert, Copy } from '@lucide/svelte';

  type Status = 'idle' | 'sending' | 'done' | 'error';

  let category = $state<'bug' | 'feature' | 'other'>('bug');
  let message = $state('');
  let email = $state('');
  let status = $state<Status>('idle');
  let errorText = $state('');

  let copyStatus = $state('');
  // The exact metadata-only project snapshot shown below is sent with the report.
  const context = $derived({
    version: APP_VERSION,
    category,
    project: project.name,
    tracks: doc.tracks.length,
    clips: doc.clips.length,
    assets: assets.length,
    timelineDurationSeconds: getTimelineEnd(),
    projectSnapshot: JSON.parse(exportProjectJSON()),
    media: assets.map((asset) => ({
      name: asset.name,
      kind: asset.kind,
      fileType:
        fileStore.get(asset.id)?.type || asset.name.split('.').pop()?.toLowerCase() || 'unknown',
      sizeBytes: fileStore.get(asset.id)?.size ?? null,
      durationSeconds: asset.duration,
      width: asset.width,
      height: asset.height,
      status: asset.missing ? 'offline' : asset.loading ? 'loading' : 'online'
    })),
    userAgent: navigator.userAgent,
    url: location.origin + location.pathname
  });
  const transcript = $derived(JSON.stringify(context, null, 2));
  async function copyDiagnostics() {
    try {
      await navigator.clipboard.writeText(transcript);
      copyStatus = 'Copied';
    } catch {
      copyStatus = 'Select and copy the transcript below.';
    }
  }

  function close() {
    if (status === 'sending') return;
    ui.reportOpen = false;
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('[aria-label="More options"]')?.focus()
    );
    // Reset for next time, but only once the dialog is actually dismissed.
    setTimeout(() => {
      if (!ui.reportOpen) {
        message = '';
        email = '';
        status = 'idle';
        errorText = '';
        category = 'bug';
        copyStatus = '';
      }
    }, 200);
  }

  async function submit() {
    if (!message.trim() || status === 'sending') return;
    status = 'sending';
    errorText = '';
    const attachedTranscript = transcript;
    const body = message.trim();
    const title = body.split('\n')[0].slice(0, 100) || 'Untitled';
    const description = body + '\n\n— attached diagnostics —\n' + attachedTranscript;
    try {
      await feedback.submit({
        type: category === 'feature' ? 'feature' : 'bug',
        target: 'splice',
        title,
        description,
        contact: email.trim() || undefined
      });
      status = 'done';
    } catch (e) {
      status = 'error';
      errorText = e instanceof Error ? e.message : 'Network error';
    }
  }
</script>

{#if ui.reportOpen}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div class="shortcuts-overlay" onclick={close} role="presentation">
    <div
      class="shortcuts-dialog project-dialog"
      onclick={(e) => e.stopPropagation()}
      role="dialog"
      aria-modal="true"
      tabindex="-1"
    >
      <div class="shortcuts-head">
        <span class="mono-caps">Report an Issue</span>
        {#if status !== 'sending'}<button
            class="btn btn--icon"
            aria-label="Close report"
            onclick={close}><X size={16} /></button
          >{/if}
      </div>

      <div class="project-dialog-body">
        {#if status === 'done'}
          <div class="ri-status mono"><CircleCheck size={14} /> THANKS — REPORT SENT</div>
          <div class="ri-note mono">We'll take a look. You can close this window.</div>
          <div class="export-actions">
            <button class="btn btn--mono btn--solid" onclick={close}>CLOSE</button>
          </div>
        {:else}
          <div class="project-field">
            <span class="project-field-label">TYPE</span>
            <Select
              label="TYPE"
              value={category}
              disabled={status === 'sending'}
              options={[
                { value: 'bug', label: 'Bug' },
                { value: 'feature', label: 'Feature request' },
                { value: 'other', label: 'Other' }
              ]}
              onchange={(value) => (category = value as typeof category)}
            />
          </div>

          <label class="ri-field">
            <span class="project-field-label">WHAT HAPPENED?</span>
            <textarea
              class="project-field-input ri-textarea"
              bind:value={message}
              rows="5"
              placeholder="Describe the issue or idea. Steps to reproduce help a lot."
              disabled={status === 'sending'}
            ></textarea>
          </label>

          <label class="project-field">
            <span class="project-field-label">EMAIL <span class="ri-opt">(optional)</span></span>
            <input
              class="project-field-input"
              type="email"
              bind:value={email}
              placeholder="so we can follow up"
              spellcheck="false"
              disabled={status === 'sending'}
            />
          </label>

          <section class="ri-attachment" aria-label="Attached diagnostics">
            <div class="ri-attachment-head">
              <h2>Attached diagnostics</h2>
              <button class="btn" onclick={copyDiagnostics}
                ><Copy size={14} /> Copy diagnostics</button
              >
            </div>
            <p class="project-note selectable">
              {context.tracks} tracks · {context.clips} clips · {context.assets} media sources · {context.timelineDurationSeconds.toFixed(
                2
              )} seconds
            </p>
            <p class="project-note selectable">
              Includes a metadata-only .splice snapshot, export settings, clip timings, media names,
              types, durations and dimensions. Available file sizes and browser details are
              included.
            </p>
            <details class="ri-context">
              <summary>View attached data</summary>
              <pre class="ri-context-pre mono">{transcript}</pre>
            </details>
            {#if copyStatus}<span class="project-note" role="status">{copyStatus}</span>{/if}
          </section>
          <p class="ri-anon selectable">
            Media files are never attached. Project names, filenames and the data shown above are
            sent with your message. Email is optional.
          </p>

          {#if status === 'error'}
            <div class="ri-error mono">
              <TriangleAlert size={14} /> Couldn't send ({errorText}). Your message is still here;
              try again.
            </div>
          {/if}

          <div class="export-actions">
            <button class="btn btn--mono" onclick={close} disabled={status === 'sending'}
              >CANCEL</button
            >
            <button
              class="btn btn--mono btn--solid"
              onclick={submit}
              disabled={!message.trim() || status === 'sending'}
            >
              {status === 'sending' ? 'SENDING…' : 'SEND REPORT'}
            </button>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}

<style>
  .ri-attachment {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border: 1px solid var(--divider);
  }
  .ri-attachment-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .ri-attachment-head h2 {
    font-size: 13px;
    margin: 0;
  }
  .ri-opt {
    color: var(--muted);
  }
  .ri-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .ri-textarea {
    font-family: var(--mono);
    font-size: 12px;
    line-height: 1.5;
    padding: 8px;
    border: 2px solid var(--ink);
    background: var(--surface);
    color: var(--ink);
    border-radius: 0;
    resize: vertical;
    width: 100%;
    box-sizing: border-box;
  }
  .ri-context {
    font-size: 12px;
    color: var(--muted);
  }
  .ri-context summary {
    cursor: pointer;
    letter-spacing: 0.04em;
  }
  .ri-context-pre {
    margin: 8px 0 0;
    padding: 8px;
    background: var(--bg);
    border: 1px solid var(--divider);
    font-size: 12px;
    line-height: 1.5;
    max-height: 240px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .ri-anon {
    font-size: 12px;
    line-height: 1.5;
    color: var(--muted);
  }
  .ri-status {
    font-size: 13px;
    letter-spacing: 0.06em;
  }
  .ri-note {
    font-size: 11px;
    color: var(--muted);
  }
  .ri-error {
    font-size: 12px;
    line-height: 1.5;
    color: var(--danger);
  }
  .export-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
</style>
