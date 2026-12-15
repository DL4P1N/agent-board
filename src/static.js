// The web board's own files (public/), for every board. Browsers that accept gzip get the text files gzipped
// (see wantsGzip; Node's zlib, compressed once per file, off the main thread, and kept in memory until the file
// changes); the 3D
// office's chunks, whose names carry a content hash, may be cached for a year; the rest is checked on each load.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import { PUBLIC_DIR } from './config.js';
import { wantsGzip, GZIP_VARY } from './http-util.js';

const TEXT = /\.(html|js|mjs|css|svg|json|txt|map|md|webmanifest)$/i;
// office/<name>-<8-character hash>.js|css, as Vite names them (embed.js has no hash: it's the entry point).
const HASHED = /^office\/[\w.-]+-[\w-]{8}\.(js|css)$/;
const LIST_MS = 2000;
const MAX_ZIPPED = 500;
const cacheControl = (rel) => (HASHED.test(rel) ? 'public, max-age=31536000, immutable' : 'public, max-age=0');

export function staticFiles(root) {
  root = path.resolve(root);
  const rel = (file) => path.relative(root, file).split(path.sep).join('/');
  const plain = express.static(root, {
    setHeaders: (res, file) => {
      res.set('Cache-Control', cacheControl(rel(file)));
      if (TEXT.test(file)) res.set('Vary', GZIP_VARY);
    },
  });
  // Only a file asked for by its own name is gzipped and kept: on a file system that ignores case (Windows, macOS)
  // "/OFFICE/x.JS" and "/office/x.js" are the same file, and a cache keyed by the spelling would compress a big file
  // again, and keep another copy, for each of its many spellings. Names are read from the folder, again at most once
  // every LIST_MS when a request names a file that isn't on the list (a rebuilt office chunk); any other spelling of
  // a file is served by express.static, uncompressed. So the cache holds at most one entry per file under root.
  let names = new Set(); // paths under root, '/'-separated, as the folder spells them
  let listedAt = -Infinity;
  const relist = () => {
    const found = new Set();
    const walk = (dir, prefix, depth) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        if (e.isDirectory() && depth < 8) walk(path.join(dir, e.name), `${prefix}${e.name}/`, depth + 1);
        else if (e.isFile() && TEXT.test(e.name)) found.add(prefix + e.name);
      }
    };
    walk(root, '', 0);
    names = found; listedAt = Date.now();
  };
  const listed = (r) => {
    if (!names.has(r) && Date.now() - listedAt > LIST_MS) relist();
    return names.has(r);
  };
  const zipped = new Map(); // absolute path -> { mtimeMs, size, gz: Promise<Buffer>, etag }

  function gzipped(req, res, next) {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !wantsGzip(req)) return next();
    let p;
    try { p = decodeURIComponent(req.path); } catch { return next(); }
    if (p.endsWith('/')) {
      // "/b/<slug>" without its slash: express.static redirects to "/b/<slug>/", so the page's relative links work.
      if (!req.originalUrl.split('?')[0].endsWith('/')) return next();
      p += 'index.html';
    }
    if (!TEXT.test(p) || p.includes('\0') || p.split('/').some((s) => s.startsWith('.'))) return next();
    const file = path.join(root, p);
    if (!file.startsWith(root + path.sep)) return next();
    let st;
    try { st = fs.statSync(file); } catch { return next(); }
    if (!st.isFile() || !listed(rel(file))) return next();
    let z = zipped.get(file);
    if (!z || z.mtimeMs !== st.mtimeMs || z.size !== st.size) {
      const gz = fs.promises.readFile(file).then((buf) => new Promise((resolve, reject) => zlib.gzip(buf, { level: 9 }, (e, out) => (e ? reject(e) : resolve(out)))));
      z = { mtimeMs: st.mtimeMs, size: st.size, gz, etag: `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-gz"` };
      zipped.delete(file);
      zipped.set(file, z);
      // Never more entries than files (see above); this bound is for a folder that keeps gaining new names.
      while (zipped.size > MAX_ZIPPED) zipped.delete(zipped.keys().next().value);
      gz.catch(() => { if (zipped.get(file) === z) zipped.delete(file); });
    }
    z.gz.then((body) => {
      if (res.headersSent || res.destroyed) return;
      res.set({ Vary: GZIP_VARY, 'Cache-Control': cacheControl(rel(file)), ETag: z.etag, 'Last-Modified': st.mtime.toUTCString() });
      res.type(path.extname(file));
      if (req.fresh) return res.status(304).end();
      res.set({ 'Content-Encoding': 'gzip', 'Content-Length': String(body.length) });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }, () => next());
  }

  return [gzipped, plain];
}

// One for all boards, so each file is compressed once.
export const publicFiles = staticFiles(PUBLIC_DIR);
