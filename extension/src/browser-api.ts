/**
 * Returns the active WebExtension API namespace (`browser` in Firefox, `chrome` in Chromium).
 * Firefox exposes Promise-returning MV3 APIs on `browser`; Chromium exposes them on `chrome`.
 */
export function extensionApi(): typeof chrome | undefined {
  const root = globalThis as {
    browser?: typeof chrome;
    chrome?: typeof chrome;
  };
  return root.browser ?? root.chrome;
}
