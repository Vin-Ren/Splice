import { createFeedbackClient } from './client.js';

// Build-time API base — set VITE_FEEDBACK_URL when building/deploying SPLICE.
// Falls back to the local BentoFeedback dev server.
const baseUrl = import.meta.env.VITE_FEEDBACK_URL || 'http://localhost:8787/v1';

export const feedback = createFeedbackClient({ baseUrl, app: 'splice' });

export * from './types.js';
