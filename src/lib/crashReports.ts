// Crash reports (Sentry, see main.tsx) are sent only after the user turns them on in
// Settings -> Privacy, and only in builds made with a Sentry key. Nothing goes to Google:
// the app's Google Analytics usage stats were removed (user's decision, 2026-11-30).
export const CRASH_REPORT_CONSENT_KEY = "langhire_telemetry";

export function rememberCrashReportConsent(enabled: boolean): void {
  try {
    localStorage.setItem(CRASH_REPORT_CONSENT_KEY, String(enabled));
  } catch { /* storage unavailable: nothing is sent without it (see main.tsx) */ }
}
