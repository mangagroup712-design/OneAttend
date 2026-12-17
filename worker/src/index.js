// OneAttend terminal kiosk API — Cloudflare Workers edition.
//
// Same behavior, response shapes, QR payload, token rotation, idempotency
// and sub-owner support as ../server-terminal.ts (the Express / Cloud Run
// version, kept for reference), ported to a dependency-free fetch handler
// so it can run on the Workers free plan without billing.
//
// A Raspberry Pi-class terminal pairs with the owner's account using a
// short-lived 6-digit code issued from the web admin UI, then receives a
// scoped, revocable device token. The terminal never sees Google
// credentials. All Firestore access goes through the Firestore REST API
// with a service account (FIREBASE_SERVICE_ACCOUNT_JSON secret, raw JSON
// or base64).
//
// Vars (wrangler.toml, non-secret): FIRESTORE_DATABASE_ID,
// FIREBASE_WEB_API_KEY (public client key, used only to verify Firebase
// ID tokens via identitytoolkit), ALLOWED_ORIGIN (optional override).

const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const PAIR_ATTEMPT_LIMIT = 10;
const PAIR_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ROTATION_SECONDS = 30;
const TOKEN_GRACE_SECONDS = 15;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_ALLOWED_ORIGIN = 'https://1attend.max7.work';

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function generatePairingCode() {
  // Rejection sampling to avoid modulo bias.
  const limit = Math.floor(0x100000000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return String(buf[0] % 1_000_000).padStart(6, '0');
}

export function generateSecurityToken(length = 8) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return result;
}

export function generateSafeId(prefix) {
  const rand = generateSecurityToken(10).toLowerCase();
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function generateDeviceSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export function parseDeviceToken(authHeader) {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const deviceId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!ID_PATTERN.test(deviceId) || secret.length < 16 || secret.length > 256) return null;
  return { deviceId, secret };
}

export function isRotationDue(nowMs, tokenExpiresAtMs) {
  // Token is issued with expiry = issue + rotation + grace. Rotate when the
  // grace window starts so scanners always see a fresh code.
  return nowMs >= tokenExpiresAtMs - TOKEN_GRACE_SECONDS * 1000;
}

export function dateKeyTokyo(nowMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
  return parts; // en-CA yields YYYY-MM-DD
}

export function encodeQrPayload(groupId, sessionId, token) {
  const params = new URLSearchParams({ g: groupId, s: sessionId, t: token.toUpperCase() });
  return `clubqr://v1?${params.toString()}`;
}

export function timingSafeEqualStr(a, b) {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i += 1) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

// Firestore REST value encode/decode. Timestamps decode to epoch ms.
export function encodeValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  switch (typeof value) {
    case 'string':
      return { stringValue: value };
    case 'boolean':
      return { booleanValue: value };
    case 'number':
      return Number.isInteger(value)
        ? { integerValue: String(value) }
        : { doubleValue: value };
    case 'object': {
      if (Array.isArray(value)) {
        return { arrayValue: { values: value.map(encodeValue) } };
      }
      return { mapValue: { fields: encodeFields(value) } };
    }
    default:
      return { stringValue: String(value) };
  }
}

export function decodeValue(value) {
  if (!value) return undefined;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return Date.parse(String(value.timestampValue));
  if ('arrayValue' in value) {
    return (value.arrayValue.values ?? []).map(decodeValue);
  }
  if ('mapValue' in value) {
    return decodeFields(value.mapValue.fields ?? {});
  }
  return undefined;
}

export function encodeFields(data) {
  const fields = {};
  for (const [key, value] of Object.entries(data)) {
    fields[key] = encodeValue(value);
  }
  return fields;
}

export function decodeFields(fields) {
  const data = {};
  for (const [key, value] of Object.entries(fields)) {
    data[key] = decodeValue(value);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Service account + Firestore REST client
// ---------------------------------------------------------------------------

export function loadServiceAccount(env) {
  const raw = String(env?.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    let jsonText = raw;
    if (!raw.startsWith('{')) {
      const binary = atob(raw.replace(/\s+/g, ''));
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      jsonText = new TextDecoder().decode(bytes);
    }
    const parsed = JSON.parse(jsonText);
    const projectId = String(parsed.project_id ?? '');
    const clientEmail = String(parsed.client_email ?? '');
    const privateKey = String(parsed.private_key ?? '').replace(/\\n/g, '\n');
    if (!projectId || !clientEmail || !privateKey.includes('PRIVATE KEY')) return null;
    return { projectId, clientEmail, privateKey };
  } catch {
    return null;
  }
}

export function base64Url(input) {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function importPrivateKey(pem) {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(body);
  const der = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(
    'pkcs8',
    der,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

// Build (and sign) the OAuth2 JWT assertion for the service account.
// Exported for tests.
export async function buildServiceAccountJwt(serviceAccount, nowMs = Date.now()) {
  const nowSec = Math.floor(nowMs / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64Url(
    JSON.stringify({
      iss: serviceAccount.clientEmail,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const unsigned = `${header}.${claims}`;
  const key = await importPrivateKey(serviceAccount.privateKey);
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}

class FirestoreRestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Per-isolate caches (Workers may reuse an isolate across requests).
let cachedAccessToken = null; // { token, expiresAtMs, clientEmail }
const pairAttempts = new Map();

function makeClient(env) {
  const serviceAccount = loadServiceAccount(env);
  const databaseId = String(env?.FIRESTORE_DATABASE_ID || '').trim() || '(default)';

  async function getAccessToken() {
    if (!serviceAccount) throw new Error('terminal_not_configured');
    if (
      cachedAccessToken &&
      cachedAccessToken.clientEmail === serviceAccount.clientEmail &&
      cachedAccessToken.expiresAtMs > Date.now() + 60_000
    ) {
      return cachedAccessToken.token;
    }
    const assertion = await buildServiceAccountJwt(serviceAccount);
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    if (!res.ok) throw new Error(`oauth_token_failed_${res.status}`);
    const data = await res.json();
    if (!data.access_token) throw new Error('oauth_token_missing');
    cachedAccessToken = {
      token: data.access_token,
      expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
      clientEmail: serviceAccount.clientEmail,
    };
    return cachedAccessToken.token;
  }

  function documentsBase() {
    if (!serviceAccount) throw new Error('terminal_not_configured');
    return `https://firestore.googleapis.com/v1/projects/${serviceAccount.projectId}/databases/${databaseId}/documents`;
  }

  function documentName(docPath) {
    if (!serviceAccount) throw new Error('terminal_not_configured');
    return `projects/${serviceAccount.projectId}/databases/${databaseId}/documents/${docPath}`;
  }

  async function firestoreFetch(method, url, body) {
    const token = await getAccessToken();
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!res.ok) {
      throw new FirestoreRestError(res.status, `firestore_${res.status}`);
    }
    return parsed;
  }

  function toFsDoc(raw) {
    const name = String(raw.name ?? '');
    const marker = '/documents/';
    const docPath = name.includes(marker)
      ? name.slice(name.indexOf(marker) + marker.length)
      : name;
    const id = docPath.split('/').pop() ?? '';
    return {
      id,
      path: docPath,
      data: decodeFields(raw.fields ?? {}),
      updateTime: typeof raw.updateTime === 'string' ? raw.updateTime : undefined,
    };
  }

  async function getDoc(docPath) {
    try {
      const raw = await firestoreFetch('GET', `${documentsBase()}/${docPath}`);
      return toFsDoc(raw);
    } catch (err) {
      if (err instanceof FirestoreRestError && err.status === 404) return null;
      throw err;
    }
  }

  async function createDoc(collectionPath, docId, data) {
    const raw = await firestoreFetch(
      'POST',
      `${documentsBase()}/${collectionPath}?documentId=${encodeURIComponent(docId)}`,
      { fields: encodeFields(data) },
    );
    return toFsDoc(raw);
  }

  async function patchDoc(docPath, data) {
    const mask = Object.keys(data)
      .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
      .join('&');
    const raw = await firestoreFetch('PATCH', `${documentsBase()}/${docPath}?${mask}`, {
      fields: encodeFields(data),
    });
    return toFsDoc(raw);
  }

  async function queryField(parentPath, collectionId, field, op, value, limit = 200) {
    const url = parentPath
      ? `${documentsBase()}/${parentPath}:runQuery`
      : `${documentsBase()}:runQuery`;
    const raw = await firestoreFetch('POST', url, {
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: field },
            op,
            value: encodeValue(value),
          },
        },
        limit,
      },
    });
    const docs = [];
    for (const row of Array.isArray(raw) ? raw : []) {
      if (row.document) docs.push(toFsDoc(row.document));
    }
    return docs;
  }

  const queryEq = (parentPath, collectionId, field, value, limit) =>
    queryField(parentPath, collectionId, field, 'EQUAL', value, limit);
  const queryArrayContains = (parentPath, collectionId, field, value, limit) =>
    queryField(parentPath, collectionId, field, 'ARRAY_CONTAINS', value, limit);

  async function listCollection(collectionPath, pageSize = 1000) {
    const raw = await firestoreFetch(
      'GET',
      `${documentsBase()}/${collectionPath}?pageSize=${pageSize}`,
    );
    return (raw.documents ?? []).map(toFsDoc);
  }

  async function commitWrites(writes) {
    await firestoreFetch('POST', `${documentsBase()}:commit`, { writes });
  }

  async function verifyFirebaseBearerToken(authHeader) {
    const apiKey = String(env?.FIREBASE_WEB_API_KEY || '').trim();
    if (!authHeader || !authHeader.startsWith('Bearer ') || !apiKey) return null;
    const idToken = authHeader.slice(7).trim();
    if (!idToken || idToken.length > 8192) return null;
    try {
      const res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        },
      );
      if (!res.ok) return null;
      const data = await res.json();
      const user = data.users?.[0];
      if (!user?.localId || !user?.email || !user.emailVerified) return null;
      return { uid: user.localId, email: user.email.toLowerCase() };
    } catch {
      return null;
    }
  }

  return {
    configured: serviceAccount !== null,
    documentsBase,
    documentName,
    getDoc,
    createDoc,
    patchDoc,
    queryEq,
    queryArrayContains,
    listCollection,
    commitWrites,
    verifyFirebaseBearerToken,
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function pairAttemptAllowed(ip) {
  const now = Date.now();
  const entry = pairAttempts.get(ip);
  if (!entry || entry.resetAtMs <= now) {
    pairAttempts.set(ip, { count: 1, resetAtMs: now + PAIR_ATTEMPT_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= PAIR_ATTEMPT_LIMIT;
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

function strArray(value) {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

async function findActiveSession(client, groupId, ownerUid) {
  const sessions = await client.queryEq(
    `groups/${groupId}`,
    'sessions',
    'groupOwnerId',
    ownerUid,
    200,
  );
  const active = sessions
    .filter((s) => s.data.status === 'active')
    .sort((a, b) => num(b.data.createdAt) - num(a.data.createdAt));
  return active[0] ?? null;
}

function sessionPayload(groupId, session) {
  const d = session.data;
  return {
    sessionId: session.id,
    groupId,
    title: str(d.title),
    dateKey: str(d.dateKey),
    status: str(d.status),
    lateAfterMs: num(d.lateAfterMs),
    rotationSeconds: num(d.rotationSeconds) || ROTATION_SECONDS,
    tokenExpiresAtMs: num(d.tokenExpiresAt),
    activeToken: str(d.activeToken),
    qrPayload: encodeQrPayload(groupId, session.id, str(d.activeToken)),
    createdAtMs: num(d.createdAt),
    startedByDeviceId: str(d.startedByDeviceId),
  };
}

async function rotateIfDue(client, session) {
  const now = Date.now();
  const expiresAtMs = num(session.data.tokenExpiresAt);
  if (!isRotationDue(now, expiresAtMs)) return session;
  const rotationSeconds = num(session.data.rotationSeconds) || ROTATION_SECONDS;
  const nextToken = generateSecurityToken(8);
  const nextExpiry = new Date(now + (rotationSeconds + TOKEN_GRACE_SECONDS) * 1000);
  return client.patchDoc(session.path, {
    previousToken: str(session.data.activeToken),
    activeToken: nextToken,
    tokenExpiresAt: new Date(nextExpiry),
    updatedAt: new Date(now),
  });
}

function jsonResponse(status, body, corsHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });
}

async function readJsonBody(request) {
  try {
    const data = await request.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

export async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;

  // Single-file TUI, served from the app domain so a Pi can start with:
  //   curl -s https://1attend.max7.work/terminal.py | python3 -
  if (request.method === 'GET' && (path === '/terminal.py' || path === '/tui')) {
    const upstream = await fetch(
      'https://raw.githubusercontent.com/mangagroup712-design/OneAttend/main/terminal/oneattend.py',
      { cf: { cacheTtl: 300, cacheEverything: true } },
    );
    if (!upstream.ok) {
      return new Response('upstream error\n', { status: 502 });
    }
    return new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/x-python; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      },
    });
  }
  const allowedOrigin = String(env?.ALLOWED_ORIGIN || '').trim() || DEFAULT_ALLOWED_ORIGIN;
  const origin = request.headers.get('Origin');

  // CORS: same policy as server.ts. Requests without an Origin header
  // (the terminal TUI) are allowed; browsers only from the web app origin.
  const corsHeaders = {};
  if (origin) {
    if (origin !== allowedOrigin) {
      return jsonResponse(403, { ok: false, error: 'Origin not allowed' }, {});
    }
    corsHeaders['Access-Control-Allow-Origin'] = origin;
    corsHeaders['Vary'] = 'Origin';
    corsHeaders['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    corsHeaders['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const client = makeClient(env);
  const reply = (status, body) => jsonResponse(status, body, corsHeaders);
  const notConfigured = () => reply(503, { ok: false, error: 'terminal_not_configured' });
  const unauthorized = () => reply(401, { ok: false, error: 'unauthorized' });

  const requireOwner = async () => {
    const user = await client.verifyFirebaseBearerToken(
      request.headers.get('Authorization') || undefined,
    );
    return user; // null -> caller returns unauthorized()
  };

  const requireDevice = async (allowPending = false) => {
    const parsed = parseDeviceToken(request.headers.get('Authorization') || undefined);
    if (!parsed) return null;
    const doc = await client.getDoc(`terminalDevices/${parsed.deviceId}`);
    if (!doc || num(doc.data.revokedAt) > 0) return null;
    // Devices paired before approval existed have no status: treat as approved.
    const status = str(doc.data.status) || 'approved';
    if (status === 'pending' && !allowPending) return null;
    if (status !== 'pending' && status !== 'approved') return null;
    const expected = str(doc.data.tokenHash);
    const actual = await sha256Hex(parsed.secret);
    if (!timingSafeEqualStr(expected, actual)) return null;
    const now = Date.now();
    if (now - num(doc.data.lastSeenAt) > 60_000) {
      // Best-effort heartbeat; never block the request on it.
      const heartbeat = client.patchDoc(doc.path, { lastSeenAt: new Date(now) }).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(heartbeat);
    }
    return {
      deviceId: doc.id,
      status,
      path: doc.path,
      ownerUid: str(doc.data.ownerUid),
      ownerEmail: str(doc.data.ownerEmail),
      name: str(doc.data.name),
    };
  };

  // A device may operate groups its account owns or sub-owns. The group's
  // true owner uid (group.data.ownerId) stays the groupOwnerId everywhere.
  const manageableGroup = async (groupId, actorUid) => {
    if (!ID_PATTERN.test(groupId)) return null;
    const group = await client.getDoc(`groups/${groupId}`);
    if (!group) return null;
    const isOwner = str(group.data.ownerId) === actorUid;
    const isSubOwner = strArray(group.data.subOwnerIds).includes(actorUid);
    if (!isOwner && !isSubOwner) return null;
    return group;
  };

  try {
    // --- Health ---
    if (request.method === 'GET' && path === '/api/health') {
      return reply(200, {
        ok: true,
        service: 'OneAttend',
        emailConfigured: false,
        terminalConfigured: client.configured,
      });
    }

    // --- Pairing code issuance (web admin, Google login required) ---
    if (request.method === 'POST' && path === '/api/terminal/pairing-code') {
      if (!client.configured) return notConfigured();
      const user = await requireOwner();
      if (!user) return unauthorized();
      // Supersede any still-unused codes for this owner.
      const existing = await client.queryEq(null, 'devicePairingCodes', 'ownerUid', user.uid, 50);
      for (const doc of existing) {
        if (num(doc.data.usedAt) === 0 && num(doc.data.expiresAt) > Date.now()) {
          await client.patchDoc(doc.path, { usedAt: new Date() });
        }
      }
      const code = generatePairingCode();
      const expiresAtMs = Date.now() + PAIRING_CODE_TTL_MS;
      await client.createDoc('devicePairingCodes', generateSafeId('pair'), {
        codeHash: await sha256Hex(`pair:${code}`),
        ownerUid: user.uid,
        ownerEmail: user.email,
        expiresAt: new Date(expiresAtMs),
        usedAt: 0,
        createdAt: new Date(),
      });
      return reply(200, { ok: true, code, expiresAtMs });
    }

    if (request.method === 'GET' && path === '/api/terminal/devices') {
      if (!client.configured) return notConfigured();
      const user = await requireOwner();
      if (!user) return unauthorized();
      const devices = await client.queryEq(null, 'terminalDevices', 'ownerUid', user.uid, 100);
      const list = devices
        .map((doc) => ({
          deviceId: doc.id,
          name: str(doc.data.name),
          createdAtMs: num(doc.data.createdAt),
          lastSeenAtMs: num(doc.data.lastSeenAt),
          revokedAtMs: num(doc.data.revokedAt),
          status: str(doc.data.status) || 'approved',
        }))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      return reply(200, { ok: true, devices: list });
    }

    const revokeMatch = path.match(/^\/api\/terminal\/devices\/([^/]+)\/revoke$/);
    if (request.method === 'POST' && revokeMatch) {
      if (!client.configured) return notConfigured();
      const user = await requireOwner();
      if (!user) return unauthorized();
      const deviceId = decodeURIComponent(revokeMatch[1]);
      if (!ID_PATTERN.test(deviceId)) {
        return reply(400, { ok: false, error: 'invalid_device' });
      }
      const doc = await client.getDoc(`terminalDevices/${deviceId}`);
      if (!doc || str(doc.data.ownerUid) !== user.uid) {
        return reply(404, { ok: false, error: 'device_not_found' });
      }
      if (num(doc.data.revokedAt) === 0) {
        await client.patchDoc(doc.path, { revokedAt: new Date() });
      }
      return reply(200, { ok: true });
    }

    const approveMatch = path.match(/^\/api\/terminal\/devices\/([^/]+)\/approve$/);
    if (request.method === 'POST' && approveMatch) {
      if (!client.configured) return notConfigured();
      const user = await requireOwner();
      if (!user) return unauthorized();
      const deviceId = decodeURIComponent(approveMatch[1]);
      if (!ID_PATTERN.test(deviceId)) {
        return reply(400, { ok: false, error: 'invalid_device' });
      }
      const doc = await client.getDoc(`terminalDevices/${deviceId}`);
      if (!doc || str(doc.data.ownerUid) !== user.uid || num(doc.data.revokedAt) > 0) {
        return reply(404, { ok: false, error: 'device_not_found' });
      }
      await client.patchDoc(doc.path, { status: 'approved', approvedAt: new Date() });
      return reply(200, { ok: true });
    }

    // --- Active session sync / force close (web admin) ---
    if (request.method === 'GET' && path === '/api/terminal/active-session') {
      if (!client.configured) return notConfigured();
      const user = await requireOwner();
      if (!user) return unauthorized();
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const group = await manageableGroup(groupId, user.uid);
      if (!group) return reply(404, { ok: false, error: 'group_not_found' });
      const active = await findActiveSession(client, groupId, str(group.data.ownerId));
      if (!active) return reply(200, { ok: true, session: null, serverNowMs: Date.now() });
      const session = await rotateIfDue(client, active);
      const records = await client.queryEq(
        `groups/${groupId}`, 'attendance', 'sessionId', session.id, 1000,
      );
      let present = 0;
      let late = 0;
      for (const record of records) {
        if (record.data.status === 'present') present += 1;
        else if (record.data.status === 'late') late += 1;
      }
      return reply(200, {
        ok: true,
        serverNowMs: Date.now(),
        session: sessionPayload(groupId, session),
        summary: { present, late, total: records.length },
      });
    }

    if (request.method === 'POST' && path === '/api/terminal/active-session/close') {
      if (!client.configured) return notConfigured();
      const user = await requireOwner();
      if (!user) return unauthorized();
      const body = await readJsonBody(request);
      const groupId = str(body.groupId).trim();
      const group = await manageableGroup(groupId, user.uid);
      if (!group) return reply(404, { ok: false, error: 'group_not_found' });
      const active = await findActiveSession(client, groupId, str(group.data.ownerId));
      if (!active) return reply(200, { ok: true, closed: false });
      await client.patchDoc(active.path, { status: 'closed', updatedAt: new Date() });
      const deviceId = str(active.data.startedByDeviceId);
      if (deviceId && ID_PATTERN.test(deviceId)) {
        const deviceDoc = await client.getDoc(`terminalDevices/${deviceId}`);
        if (deviceDoc && num(deviceDoc.data.revokedAt) === 0) {
          await client.patchDoc(deviceDoc.path, {
            status: 'revoked',
            revokedAt: new Date(),
          });
        }
      }
      return reply(200, { ok: true, closed: true });
    }

    // --- Pairing (terminal side, no Google credentials involved) ---
    if (request.method === 'POST' && path === '/api/terminal/pair') {
      if (!client.configured) return notConfigured();
      const ip =
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
        'unknown';
      if (!pairAttemptAllowed(ip)) {
        return reply(429, { ok: false, error: 'too_many_attempts' });
      }
      const body = await readJsonBody(request);
      const code = str(body.code).trim();
      const deviceName =
        str(body.deviceName).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60) ||
        'ターミナル端末';
      if (!/^[0-9]{6}$/.test(code)) {
        return reply(400, { ok: false, error: 'invalid_code' });
      }
      const candidates = await client.queryEq(
        null,
        'devicePairingCodes',
        'codeHash',
        await sha256Hex(`pair:${code}`),
        10,
      );
      const now = Date.now();
      const match = candidates.find(
        (doc) => num(doc.data.usedAt) === 0 && num(doc.data.expiresAt) > now,
      );
      if (!match) {
        return reply(401, { ok: false, error: 'invalid_or_expired_code' });
      }
      await client.patchDoc(match.path, { usedAt: new Date(now) });
      const deviceId = generateSafeId('term');
      const secret = generateDeviceSecret();
      await client.createDoc('terminalDevices', deviceId, {
        ownerUid: str(match.data.ownerUid),
        ownerEmail: str(match.data.ownerEmail),
        name: deviceName,
        tokenHash: await sha256Hex(secret),
        status: 'pending',
        approvedAt: 0,
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
        revokedAt: 0,
      });
      return reply(200, {
        ok: true,
        deviceId,
        deviceToken: `${deviceId}.${secret}`,
        status: 'pending',
        ownerEmail: str(match.data.ownerEmail),
      });
    }

    if (request.method === 'GET' && path === '/api/terminal/pair/status') {
      if (!client.configured) return notConfigured();
      const device = await requireDevice(true);
      if (!device) return unauthorized();
      return reply(200, { ok: true, status: device.status, serverNowMs: Date.now() });
    }

    // --- Device-authenticated kiosk API ---
    if (request.method === 'GET' && path === '/api/terminal/groups') {
      if (!client.configured) return notConfigured();
      const device = await requireDevice();
      if (!device) return unauthorized();
      const [ownedGroups, subOwnedGroups] = await Promise.all([
        client.queryEq(null, 'groups', 'ownerId', device.ownerUid, 100),
        client.queryArrayContains(null, 'groups', 'subOwnerIds', device.ownerUid, 100),
      ]);
      const byId = new Map();
      for (const group of [...ownedGroups, ...subOwnedGroups]) byId.set(group.id, group);
      const list = [];
      for (const group of byId.values()) {
        const trueOwnerId = str(group.data.ownerId);
        const active = await findActiveSession(client, group.id, trueOwnerId);
        list.push({
          groupId: group.id,
          name: str(group.data.name),
          memberCount: num(group.data.memberCount),
          ownerId: trueOwnerId,
          role: trueOwnerId === device.ownerUid ? 'owner' : 'sub_owner',
          hasActiveSession: active !== null,
          activeSessionTitle: active ? str(active.data.title) : '',
        });
      }
      list.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
      return reply(200, {
        ok: true,
        serverNowMs: Date.now(),
        ownerEmail: device.ownerEmail,
        groups: list,
      });
    }

    if (request.method === 'POST' && path === '/api/terminal/sessions/start') {
      if (!client.configured) return notConfigured();
      const device = await requireDevice();
      if (!device) return unauthorized();
      const body = await readJsonBody(request);
      const groupId = str(body.groupId).trim();
      const group = await manageableGroup(groupId, device.ownerUid);
      if (!group) return reply(404, { ok: false, error: 'group_not_found' });
      const trueOwnerId = str(group.data.ownerId);
      const existing = await findActiveSession(client, groupId, trueOwnerId);
      if (existing) {
        const rotated = await rotateIfDue(client, existing);
        return reply(200, {
          ok: true,
          created: false,
          serverNowMs: Date.now(),
          session: sessionPayload(groupId, rotated),
        });
      }
      const now = Date.now();
      const title =
        str(body.title).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) ||
        `出席受付 (${dateKeyTokyo(now).slice(5).replace('-', '/')})`;
      const lateAfterMs = Math.max(0, Math.floor(num(body.lateAfterMs)));
      const sessionId = generateSafeId('sess');
      const activeToken = generateSecurityToken(8);
      const sessionData = {
        sessionId,
        groupId,
        groupOwnerId: trueOwnerId,
        title,
        dateKey: dateKeyTokyo(now),
        status: 'active',
        activeToken,
        previousToken: '',
        tokenExpiresAt: new Date(now + (ROTATION_SECONDS + TOKEN_GRACE_SECONDS) * 1000),
        rotationSeconds: ROTATION_SECONDS,
        lateAfterMs,
        startedByDeviceId: device.deviceId,
        requireLocation: false,
        locationLat: 35.0,
        locationLng: 139.0,
        locationRadiusMeters: 150,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      };
      await client.commitWrites([
        {
          update: {
            name: client.documentName(`groups/${groupId}/sessions/${sessionId}`),
            fields: encodeFields(sessionData),
          },
          currentDocument: { exists: false },
        },
        {
          transform: {
            document: client.documentName(`groups/${groupId}`),
            fieldTransforms: [
              { fieldPath: 'totalSessions', increment: { integerValue: '1' } },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        },
      ]);
      const created = await client.getDoc(`groups/${groupId}/sessions/${sessionId}`);
      return reply(200, {
        ok: true,
        created: true,
        serverNowMs: Date.now(),
        session: created
          ? sessionPayload(groupId, created)
          : sessionPayload(groupId, {
              id: sessionId,
              path: `groups/${groupId}/sessions/${sessionId}`,
              data: {
                ...sessionData,
                tokenExpiresAt: new Date(now + (ROTATION_SECONDS + TOKEN_GRACE_SECONDS) * 1000),
                createdAt: now,
              },
            }),
      });
    }

    if (request.method === 'GET' && path === '/api/terminal/sessions/current') {
      if (!client.configured) return notConfigured();
      const device = await requireDevice();
      if (!device) return unauthorized();
      const groupId = String(url.searchParams.get('groupId') ?? '').trim();
      const group = await manageableGroup(groupId, device.ownerUid);
      if (!group) return reply(404, { ok: false, error: 'group_not_found' });
      const trueOwnerId = str(group.data.ownerId);
      const groupInfo = {
        groupId,
        name: str(group.data.name),
        memberCount: num(group.data.memberCount),
        ownerId: trueOwnerId,
        role: trueOwnerId === device.ownerUid ? 'owner' : 'sub_owner',
      };
      const active = await findActiveSession(client, groupId, trueOwnerId);
      if (!active) {
        return reply(200, {
          ok: true,
          serverNowMs: Date.now(),
          group: groupInfo,
          session: null,
          summary: null,
        });
      }
      const session = await rotateIfDue(client, active);
      const [records, members] = await Promise.all([
        client.queryEq(`groups/${groupId}`, 'attendance', 'sessionId', session.id, 1000),
        client.listCollection(`groups/${groupId}/members`, 1000),
      ]);
      let present = 0;
      let late = 0;
      let excused = 0;
      for (const record of records) {
        if (record.data.status === 'present') present += 1;
        else if (record.data.status === 'late') late += 1;
        else if (record.data.status === 'excused') excused += 1;
      }
      const recent = records
        .slice()
        .sort((a, b) => num(b.data.scannedAt) - num(a.data.scannedAt))
        .slice(0, 5)
        .map((record) => ({
          memberName: str(record.data.memberName),
          status: str(record.data.status),
          scannedAtMs: num(record.data.scannedAt),
        }));
      const totalMembers = members.length || groupInfo.memberCount;
      return reply(200, {
        ok: true,
        serverNowMs: Date.now(),
        group: groupInfo,
        session: sessionPayload(groupId, session),
        summary: {
          present,
          late,
          excused,
          totalMembers,
          notYet: Math.max(0, totalMembers - present - late - excused),
          recent,
        },
      });
    }

    if (request.method === 'POST' && path === '/api/terminal/sessions/close') {
      if (!client.configured) return notConfigured();
      const device = await requireDevice();
      if (!device) return unauthorized();
      const body = await readJsonBody(request);
      const groupId = str(body.groupId).trim();
      const sessionId = str(body.sessionId).trim();
      const group = await manageableGroup(groupId, device.ownerUid);
      if (!group || !ID_PATTERN.test(sessionId)) {
        return reply(404, { ok: false, error: 'session_not_found' });
      }
      const session = await client.getDoc(`groups/${groupId}/sessions/${sessionId}`);
      if (!session || str(session.data.groupOwnerId) !== str(group.data.ownerId)) {
        return reply(404, { ok: false, error: 'session_not_found' });
      }
      if (str(session.data.status) !== 'closed') {
        await client.patchDoc(session.path, { status: 'closed', updatedAt: new Date() });
      }
      // One approval = one reception: closing revokes the device token.
      await client.patchDoc(device.path, {
        status: 'revoked',
        revokedAt: new Date(),
      });
      return reply(200, { ok: true, deviceRevoked: true, serverNowMs: Date.now() });
    }

    return reply(404, { ok: false, error: 'not_found' });
  } catch (err) {
    console.error('terminal api error:', err instanceof Error ? err.message : 'unknown');
    return reply(502, { ok: false, error: 'terminal_upstream_error' });
  }
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};
