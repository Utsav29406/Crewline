import { del, issueSignedToken, presignUrl, put } from '@vercel/blob';
import express from 'express';
import { rateLimit } from './auth.js';

/**
 * Files people upload (employee documents, task attachments) live in the private Blob store. Reading one goes
 * through a link that works for a few minutes, handed out only after the API has checked who is asking.
 */
export async function signedUrl(pathname, { minutes = 10, download = false } = {}) {
  const validUntil = Date.now() + minutes * 60 * 1000;
  const token = await issueSignedToken({ pathname, operations: ['get'], validUntil });
  const { presignedUrl } = await presignUrl(token, { operation: 'get', pathname, access: 'private', validUntil });
  if (!download) return presignedUrl;
  const url = new URL(presignedUrl);
  url.searchParams.set('download', '1');
  return url.toString();
}

const MAX_FILE_BYTES = 4 * 1024 * 1024; // Vercel caps a request body at 4.5 MB
const TYPES = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
};

/** The raw request body as the file (the name comes in ?name=); everything else is rejected before it's read. */
export const fileBody = express.raw({ type: () => true, limit: MAX_FILE_BYTES });

/** Checks an upload; returns { error } or { name, ext, contentType, bytes }. */
export function checkUpload(req) {
  const name = String(req.query.name || '').replace(/[\\/\0]/g, '').trim().slice(0, 150);
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  if (!name || !TYPES[ext]) return { error: 'Upload a PDF, image, Word, Excel, text or zip file' };
  if (!Buffer.isBuffer(req.body) || !req.body.length) return { error: 'The file is empty' };
  if (req.body.length > MAX_FILE_BYTES) return { error: 'Files can be up to 4 MB' };
  if (!contentMatches(ext, req.body)) return { error: `This file isn't a real .${ext} file. Upload the original file.` };
  return { name, ext, contentType: TYPES[ext], bytes: req.body.length };
}

// The first bytes of each kind of file, so a renamed file (say a web page called photo.png) is turned away.
const starts = (buf, ...sig) => sig.every((b, i) => b === null || buf[i] === b);
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // .doc / .xls
const ZIP = [0x50, 0x4b]; // .zip, and .docx / .xlsx inside
const MAGIC = {
  pdf: (b) => starts(b, 0x25, 0x50, 0x44, 0x46), // %PDF
  png: (b) => starts(b, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  jpg: (b) => starts(b, 0xff, 0xd8, 0xff),
  jpeg: (b) => starts(b, 0xff, 0xd8, 0xff),
  webp: (b) => starts(b, 0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50), // RIFF....WEBP
  doc: (b) => starts(b, ...OLE),
  xls: (b) => starts(b, ...OLE),
  docx: (b) => starts(b, ...ZIP),
  xlsx: (b) => starts(b, ...ZIP),
  zip: (b) => starts(b, ...ZIP),
  // Plain text: no NUL bytes and nothing a browser would run as a page.
  txt: (b) => isPlainText(b),
  csv: (b) => isPlainText(b),
};
function isPlainText(buf) {
  // UTF-16 text (Windows "Unicode" .txt / .csv) starts with a byte-order mark and is full of zero bytes.
  const utf16 = starts(buf, 0xff, 0xfe) || starts(buf, 0xfe, 0xff);
  if (!utf16 && buf.includes(0)) return false;
  const head = (utf16 ? buf.subarray(2, 2048).toString(starts(buf, 0xff, 0xfe) ? 'utf16le' : 'latin1').replace(/\0/g, '') : buf.subarray(0, 1024).toString('utf8'))
    .trimStart().toLowerCase();
  return !/^<(!doctype|html|script|svg|\?xml)/.test(head);
}
const contentMatches = (ext, buf) => Boolean(MAGIC[ext]?.(buf));

export async function storeFile(prefix, file, body) {
  const safe = file.name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80);
  const blob = await put(`${prefix}/${safe}`, body, { access: 'private', contentType: file.contentType, addRandomSuffix: true });
  return blob.pathname;
}

/** Deletes many files, 500 per call; failures are logged, not thrown (the rows are already gone). */
export async function removeFiles(pathnames) {
  for (let i = 0; i < pathnames.length; i += 500) {
    await del(pathnames.slice(i, i + 500)).catch((err) => console.error('blob delete failed', err.message));
  }
}

export const removeFile = (pathname) => del(pathname).catch((err) => console.error('blob delete failed', pathname, err.message));

/** Uploads per person: each one is a paid Blob operation, so a runaway script can't use up the month's quota. */
export const uploadLimit = rateLimit({ windowMs: 60_000, max: 20, key: (req) => req.user.id });
