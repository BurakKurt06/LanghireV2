/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GA_MEASUREMENT_ID: string;
  readonly VITE_SENTRY_DSN: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The app's version from package.json, put in when the app is built or tested (vite.config.ts `define`). */
declare const __APP_VERSION__: string;
