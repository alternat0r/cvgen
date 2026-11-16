// Combines two people's edits of the same document, field by field.
//
// `base` is the version both started from, `mine` is this person's edited copy and `theirs` is the latest on the
// server. A part only one side changed is taken from that side. A part both changed to different things keeps `mine`,
// so what a person just typed is never thrown away under them, and the other person sees it next time they look.
// Lists that both sides only added to (new jobs, new skills) keep both additions.

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Returns `{ value, overridden }`: the merged document, and how many places had two different edits. */
export function mergeDocuments(base, mine, theirs) {
  let overridden = 0;

  const merge = (b, m, t) => {
    if (same(m, t)) return m;
    if (same(m, b)) return t;
    if (same(t, b)) return m;

    if (isObject(m) && isObject(t)) {
      const baseObject = isObject(b) ? b : {};
      const out = {};
      for (const key of new Set([...Object.keys(m), ...Object.keys(t)])) {
        // A key one side removed and the other left alone stays removed; one side's new key is kept.
        const value = merge(baseObject[key], m[key], t[key]);
        if (value !== undefined) out[key] = value;
      }
      return out;
    }

    if (Array.isArray(m) && Array.isArray(t) && Array.isArray(b)) {
      // Both only added to the end: keep both sets of additions.
      const startsWith = (list) => list.length >= b.length && b.every((item, i) => same(item, list[i]));
      if (startsWith(m) && startsWith(t)) return [...m, ...t.slice(b.length)];
      // Same number of items as before on both sides: merge item by item.
      if (m.length === b.length && t.length === b.length) return m.map((item, i) => merge(b[i], item, t[i]));
    }

    overridden += 1;
    return m;
  };

  return { value: merge(base, mine, theirs), overridden };
}
