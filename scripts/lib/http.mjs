// Reading what a board server answers, for join and doctor. The server may be broken, or not the board it claims to be.

export const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Where a board that moved says it is now: only a /b/<name> path on the same server counts ('' for anything else, such
// as "@other.host/…", which after the board's address would name another host).
export const movedTo = (m) => {
  const to = isObject(m) ? m.moved_to : '';
  return typeof to === 'string' && /^\/b\/[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(to) ? to : '';
};
