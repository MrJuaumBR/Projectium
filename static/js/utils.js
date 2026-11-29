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