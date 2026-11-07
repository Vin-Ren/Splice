<script lang="ts">
  import { ui } from '../state/ui.svelte.js';
  import { project, doc, assets } from '../state/document.svelte.js';
  import { APP_VERSION } from '../version.js';
  import { feedback } from '../feedback/index.js';
  import { X, CircleCheck, TriangleAlert } from '@lucide/svelte';

  type Status = 'idle' | 'sending' | 'done' | 'error';

  let category = $state<'bug' | 'feature' | 'other'>('bug');
  let message = $state('');
  let email = $state('');
  let status = $state<Status>('idle');
  let errorText = $state('');

  // Context auto-attached to every report — saves the user describing their setup.
  const context = $derived({
    version: APP_VERSION,
    project: project.name,
    tracks: doc.tracks.length,
    clips: doc.clips.length,
    assets: assets.length,
    userAgent: navigator.userAgent,
    url: location.href
  });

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
      }
    }, 200);
  }

  async function submit() {
    if (!message.trim() || status === 'sending') return;
    status = 'sending';
    errorText = '';
    const ctx = $state.snapshot(context);
    const body = message.trim();
    const title = body.split('\n')[0].slice(0, 100) || 'Untitled';
    const description =
      body +
      `\n\n— context —\n` +
      `v${ctx.version} · ${ctx.tracks} tracks · ${ctx.clips} clips · ${ctx.assets} assets\n` +
      `${ctx.userAgent}\n${ctx.url}`;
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
      class="shortcuts-dialog export-dialog"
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

      <div class="export-body">
        {#if status === 'done'}
          <div class="ri-status mono"><CircleCheck size={14} /> THANKS — REPORT SENT</div>
          <div class="ri-note mono">We'll take a look. You can close this window.</div>
          <div class="export-actions">
            <button class="btn btn--mono btn--solid" onclick={close}>CLOSE</button>
          </div>
        {:else}
          <label class="export-field">
            <span class="export-label mono">TYPE</span>
            <select
              class="export-select mono"
              bind:value={category}
              disabled={status === 'sending'}
            >
              <option value="bug">Bug</option>
              <option value="feature">Feature request</option>
              <option value="other">Other</option>
            </select>
          </label>

          <label class="ri-field">
            <span class="export-label mono">WHAT HAPPENED?</span>
            <textarea
              class="ri-textarea mono"
              bind:value={message}
              rows="5"
              placeholder="Describe the issue or idea. Steps to reproduce help a lot."
              disabled={status === 'sending'}
            ></textarea>
          </label>

          <label class="export-field">
            <span class="export-label mono">EMAIL <span class="ri-opt">(optional)</span></span>
            <input
              class="export-select mono"
              type="email"
              bind:value={email}
              placeholder="so we can follow up"
              spellcheck="false"
              disabled={status === 'sending'}
            />
          </label>

          <details class="ri-context">
            <summary class="mono"
              >Attached: v{context.version} · {context.tracks} tracks · {context.clips} clips · {context.assets}
              assets</summary
            >
            <pre class="ri-context-pre mono">{JSON.stringify(context, null, 2)}</pre>
          </details>

          <div class="ri-anon mono">
            This report is anonymous — only the details above are sent (no media, no account). We
            can't identify you unless you choose to add your email.
          </div>

          {#if status === 'error'}
            <div class="ri-error mono">
              <TriangleAlert size={14} /> Couldn't send ({errorText}). The report was logged to the
              console.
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
  .export-dialog {
    width: min(460px, 92vw);
  }
  .export-body {
    padding: 18px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .export-field {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .export-label {
    font-size: 10px;
    letter-spacing: 0.1em;
    color: var(--muted);
  }
  .ri-opt {
    color: var(--divider);
  }
  .export-select {
    font-family: var(--mono);
    font-size: 12px;
    padding: 5px 8px;
    border: 2px solid var(--ink);
    background: var(--surface);
    color: var(--ink);
    min-width: 200px;
    border-radius: 0;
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
    font-size: 10px;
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
    font-size: 10px;
    line-height: 1.5;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .ri-anon {
    font-size: 10px;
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
    font-size: 10px;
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
