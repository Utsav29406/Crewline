// The session lives in an HttpOnly cookie the server sets, so page scripts never see it. Older versions kept it in
// localStorage; such a token is sent once more (to /auth/me, which moves it into the cookie) and then forgotten.
const LEGACY_TOKEN = 'crewline.token';
const legacyToken = () => {
  try { return localStorage.getItem(LEGACY_TOKEN); } catch { return null; }
};
const forgetLegacyToken = () => {
  try { localStorage.removeItem(LEGACY_TOKEN); } catch { /* storage unavailable */ }
};
// Same for an older remembered-device pass: sent with the next sign-in, which moves it into a cookie.
const LEGACY_DEVICE = 'crewline.device';
export const legacyDevice = () => {
  try { return localStorage.getItem(LEGACY_DEVICE) || undefined; } catch { return undefined; }
};
export const forgetLegacyDevice = () => {
  try { localStorage.removeItem(LEGACY_DEVICE); } catch { /* storage unavailable */ }
};
/** Signed-in calls carry the cookie; this header tells the server the call comes from the Crewline website. */
const authHeaders = () => {
  const legacy = legacyToken();
  return { 'X-Crewline-Client': 'web', ...(legacy && { Authorization: `Bearer ${legacy}` }) };
};

class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// Same-origin by default; VITE_API_BASE points a build at an API on another address.
export const API_BASE = import.meta.env.VITE_API_BASE || '/api';

/** URL of the signed-in user's company logo, or null when the company hasn't uploaded one. */
export const companyLogoUrl = (user) =>
  user?.company_logo_v ? `${API_BASE}/companies/${user.company_id}/logo?v=${user.company_logo_v}` : null;

async function request(method, path, body) {
  const legacy = legacyToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    credentials: 'include',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...authHeaders(),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  // The server has now put the old stored session into the cookie (or rejected it): either way it's no longer needed.
  if (legacy && (res.ok || res.status === 401)) forgetLegacyToken();
  // A rejected session ends the signed-in view (sign-in pages answer 401 for a wrong password, which isn't that).
  if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('crewline:logout'));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  return data;
}

/** Fetches an authenticated file (e.g. a screenshot) and returns an object URL for <img src>. */
async function blobUrl(path) {
  const res = await fetch(`${API_BASE}${path}`, { credentials: 'include', headers: authHeaders() });
  if (!res.ok) throw new ApiError(`Request failed (${res.status})`, res.status);
  return URL.createObjectURL(await res.blob());
}

/** Sends a file as the raw request body (documents, task attachments); the name goes in the query string. */
async function upload(path, file, params = {}) {
  const qs = new URLSearchParams({ ...params, name: file.name }).toString();
  const res = await fetch(`${API_BASE}${path}?${qs}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': file.type && file.type !== 'application/json' ? file.type : 'application/octet-stream', ...authHeaders() },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || (res.status === 413 ? 'Files can be up to 4 MB' : `Upload failed (${res.status})`), res.status, data);
  return data;
}

/** Opens a file behind a short-lived link; the tab opens first so pop-up blockers allow it. */
async function openFile(path) {
  const tab = window.open('', '_blank');
  try {
    const { url } = await request('GET', path);
    if (tab) tab.location = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    throw err;
  }
}

/** Fetches a signed-in file (e.g. a payslip PDF) as a Response. */
const fetchFile = (path) => fetch(`${API_BASE}${path}`, { credentials: 'include', headers: authHeaders() });

export const api = {
  blobUrl,
  fetchFile,
  upload,
  openFile,
  get: (p) => request('GET', p),
  post: (p, b = {}) => request('POST', p, b),
  put: (p, b = {}) => request('PUT', p, b),
  patch: (p, b = {}) => request('PATCH', p, b),
  del: (p) => request('DELETE', p),
};
