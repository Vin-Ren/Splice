/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Bento Feedback service base, e.g. "https://feedback.example/v1". Set at build. */
  readonly VITE_FEEDBACK_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
