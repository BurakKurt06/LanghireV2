/**
 * True for a plain http:// address on another computer: an AI server reached that way gets the
 * API key and everything the app sends (resume, answers) unencrypted. Addresses on this PC
 * (localhost, 127.x, ::1) are fine over http.
 */
export function isPlainHttpRemote(address: string): boolean {
  let url: URL;
  try {
    url = new URL((address || "").trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return !(host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host));
}
