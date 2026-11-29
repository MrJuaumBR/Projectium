export function getParentChain(item, getParent, options = {}) {
  const { includeSelf = true, maxDepth = Infinity, reverse = true } = options;

  const chain = [];
  const seen = new Set();
  let current = item;
  let depth = 0;

  while (current != null && depth < maxDepth) {
    if (seen.has(current)) throw new Error('Cycle detected in parent chain');
    seen.add(current);
    chain.push(current);
    current = getParent(current);
    depth++;
  }

  if (!includeSelf) chain.shift(); // drop the leaf
  return reverse ? chain.reverse() : chain; // default: root -> leaf
}

export function getParentTree(item, getParent, childKey = 'parent') {
  if (item == null) return null;
  const parent = getParent(item);
  return {
    ...item,
    [childKey]: parent ? getParentTree(parent, getParent, childKey) : null,
  };
}

// Handy for DOM elements specifically.
export function getDOMParentChain(el, { includeSelf = false } = {}) {
  const start = includeSelf ? el : el?.parentElement;
  return getParentChain(start, (n) => n?.parentElement, { reverse: false }); // closest -> farthest
}

export function getCurrentBrowser() {
  const ua = navigator.userAgent;

  // Edge (Chromium‑based) – must be checked before Chrome
  if (/Edg\//.test(ua)) return 'edge';

  // Internet Explorer (legacy)
  if (/Trident\/|MSIE /.test(ua)) return 'ie';

  // Chrome / Chromium (also covers Opera, Brave, etc. – acceptable for this heuristic)
  if (/Chrome\//.test(ua) && !/Edg\//.test(ua)) return 'chrome';

  // Firefox
  if (/Firefox\//.test(ua)) return 'firefox';

  // Safari (must be checked after Chrome because Chrome UA also contains "Safari")
  if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return 'safari';

  return 'unknown';
}

export function getURLCharacterLimit() {
  const browser = getCurrentBrowser();

  switch (browser) {
    case 'chrome':
    case 'edge':
      // Chromium limits URLs to 2 MB for practical/DoS reasons.
      return 2_097_152; // 2 * 1024 * 1024

    case 'firefox':
      // Firefox's default maximum is 1 MB.
      return 1_048_576; // 1 * 1024 * 1024

    case 'safari':
      // WebKit has no explicit URL length limit; practical ceiling is ~2 GB.
      return 2_147_483_647; // 2^31 - 1

    case 'ie':
      // Historical limit still enforced by Internet Explorer.
      return 2_083;

    default:
      // Conservative fallback for unknown browsers.
      return 2_083;
  }
}