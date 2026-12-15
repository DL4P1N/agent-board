// Reading what a board server answers, for join and doctor. The server may be broken, or not the board it claims to
// be: its answer is read up to a size limit (it can't fill this laptop's memory), and what goes wrong is said in
// plain words without the server's bytes in it (a JSON parse error quotes the answer, terminal escapes and all).
export const MB = 1024 * 1024;

// An answer join or doctor can't use. Its message is ours, never the server's text, so it can be printed as it is.
export class AnswerError extends Error {}

// The answer's JSON, from at most `max` bytes of it.
export async function readJson(r, max = MB) {
  const tooBig = () => new AnswerError(`its answer is larger than ${Math.round(max / MB)} MB`);
  if (Number(r.headers.get('content-length')) > max) {
    r.body?.cancel().catch(() => {});
    throw tooBig();
  }
  const chunks = [];
  let size = 0;
  // Leaving the loop early (the throw) cancels the rest of the download.
  if (r.body) {
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > max) throw tooBig();
      chunks.push(chunk);
    }
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new AnswerError("its answer isn't JSON");
  }
}

export const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Where a board that moved says it is now: only a /b/<name> path on the same server counts ('' for anything else, such
// as "@other.host/…", which after the board's address would name another host).
export const movedTo = (m) => {
  const to = isObject(m) ? m.moved_to : '';
  return typeof to === 'string' && /^\/b\/[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(to) ? to : '';
};
