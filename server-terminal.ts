// Terminal kiosk API for OneAttend.
//
// A Raspberry Pi-class terminal pairs with the owner's account using a
// short-lived 6-digit code issued from the web admin UI, then receives a
// scoped, revocable device token. The terminal never sees Google
// credentials. All Firestore access from here goes through the Firestore
// REST API with a service account (FIREBASE_SERVICE_ACCOUNT_JSON env var,
// raw JSON or base64), so no extra dependency is needed.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Express, Request, Response } from 'express';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const PAIR_ATTEMPT_LIMIT = 10;
const PAIR_ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const ROTATION_SECONDS = 30;
const TOKEN_GRACE_SECONDS = 15;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generatePairingCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function generateSecurityToken(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  }
  return result;
}

export function generateSafeId(prefix: string): string {
  const rand = generateSecurityToken(10).toLowerCase();
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function parseDeviceToken(
  authHeader: string | undefined,
): { deviceId: string; secret: string } | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const deviceId = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!ID_PATTERN.test(deviceId) || secret.length < 16 || secret.length > 256) return null;
  return { deviceId, secret };
}

export function isRotationDue(nowMs: number, tokenExpiresAtMs: number): boolean {
  // Token is issued with expiry = issue + rotation + grace. Rotate when the
  // grace window starts so scanners always see a fresh code.
  return nowMs >= tokenExpiresAtMs - TOKEN_GRACE_SECONDS * 1000;
}

export function dateKeyTokyo(nowMs: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
  return parts; // en-CA yields YYYY-MM-DD
}

export function encodeQrPayload(groupId: string, sessionId: string, token: string): string {
  const params = new URLSearchParams({ g: groupId, s: sessionId, t: token.toUpperCase() });
  return `clubqr://v1?${params.toString()}`;
}

// Firestore REST value encode/decode. Timestamps decode to epoch ms.
export type FirestoreValue = Record<string, unknown>;

export function encodeValue(value: unknown): FirestoreValue {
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
      return { mapValue: { fields: encodeFields(value as Record<string, unknown>) } };
    }
    default:
      return { stringValue: String(value) };
  }
}

export function decodeValue(value: FirestoreValue | undefined): unknown {
  if (!value) return undefined;
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return Date.parse(String(value.timestampValue));
  if ('arrayValue' in value) {
    const arr = value.arrayValue as { values?: FirestoreValue[] };
    return (arr.values ?? []).map(decodeValue);
  }
  if ('mapValue' in value) {
    const map = value.mapValue as { fields?: Record<string, FirestoreValue> };
    return decodeFields(map.fields ?? {});
  }
  return undefined;
}

export function encodeFields(
  data: Record<string, unknown>,
): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, value] of Object.entries(data)) {
    fields[key] = encodeValue(value);
  }
  return fields;
}

export function decodeFields(
  fields: Record<string, FirestoreValue>,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    data[key] = decodeValue(value);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Service account + Firestore REST client
// ---------------------------------------------------------------------------

interface ServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

function loadServiceAccount(): ServiceAccount | null {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    const jsonText = raw.startsWith('{')
      ? raw
      : Buffer.from(raw, 'base64').toString('utf-8');
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const projectId = String(parsed.project_id ?? '');
    const clientEmail = String(parsed.client_email ?? '');
    const privateKey = String(parsed.private_key ?? '').replace(/\\n/g, '\n');
    if (!projectId || !clientEmail || !privateKey.includes('PRIVATE KEY')) return null;
    return { projectId, clientEmail, privateKey };
  } catch {
    return null;
  }
}

function loadDatabaseId(): string {
  try {
    const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Record<string, unknown>;
    const id = String(parsed.firestoreDatabaseId ?? '');
    if (id) return id;
  } catch {
    // fall through
  }
  return '(default)';
}

const serviceAccount = loadServiceAccount();
const databaseId = loadDatabaseId();

export function isTerminalConfigured(): boolean {
  return serviceAccount !== null;
}

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

async function getAccessToken(): Promise<string> {
  if (!serviceAccount) throw new Error('terminal_not_configured');
  if (cachedAccessToken && cachedAccessToken.expiresAtMs > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }
  const nowSec = Math.floor(Date.now() / 1000);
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
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(unsigned)
    .sign(serviceAccount.privateKey);
  const assertion = `${unsigned}.${base64Url(signature)}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!res.ok) throw new Error(`oauth_token_failed_${res.status}`);
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) throw new Error('oauth_token_missing');
  cachedAccessToken = {
    token: data.access_token,
    expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return cachedAccessToken.token;
}

function documentsBase(): string {
  if (!serviceAccount) throw new Error('terminal_not_configured');
  return `https://firestore.googleapis.com/v1/projects/${serviceAccount.projectId}/databases/${databaseId}/documents`;
}

function documentName(docPath: string): string {
  if (!serviceAccount) throw new Error('terminal_not_configured');
  return `projects/${serviceAccount.projectId}/databases/${databaseId}/documents/${docPath}`;
}

class FirestoreRestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function firestoreFetch(
  method: string,
  url: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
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
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }
  if (!res.ok) {
    throw new FirestoreRestError(res.status, `firestore_${res.status}`);
  }
  return parsed;
}

interface FsDoc {
  id: string;
  path: string;
  data: Record<string, unknown>;
  updateTime?: string;
}

function toFsDoc(raw: Record<string, unknown>): FsDoc {
  const name = String(raw.name ?? '');
  const marker = '/documents/';
  const docPath = name.includes(marker) ? name.slice(name.indexOf(marker) + marker.length) : name;
  const id = docPath.split('/').pop() ?? '';
  const fields = (raw.fields ?? {}) as Record<string, FirestoreValue>;
  return {
    id,
    path: docPath,
    data: decodeFields(fields),
    updateTime: typeof raw.updateTime === 'string' ? raw.updateTime : undefined,
  };
}

async function getDoc(docPath: string): Promise<FsDoc | null> {
  try {
    const raw = await firestoreFetch('GET', `${documentsBase()}/${docPath}`);
    return toFsDoc(raw);
  } catch (err) {
    if (err instanceof FirestoreRestError && err.status === 404) return null;
    throw err;
  }
}

async function createDoc(
  collectionPath: string,
  docId: string,
  data: Record<string, unknown>,
): Promise<FsDoc> {
  const raw = await firestoreFetch(
    'POST',
    `${documentsBase()}/${collectionPath}?documentId=${encodeURIComponent(docId)}`,
    { fields: encodeFields(data) },
  );
  return toFsDoc(raw);
}

async function patchDoc(
  docPath: string,
  data: Record<string, unknown>,
): Promise<FsDoc> {
  const mask = Object.keys(data)
    .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
    .join('&');
  const raw = await firestoreFetch('PATCH', `${documentsBase()}/${docPath}?${mask}`, {
    fields: encodeFields(data),
  });
  return toFsDoc(raw);
}

async function queryField(
  parentPath: string | null,
  collectionId: string,
  field: string,
  op: 'EQUAL' | 'ARRAY_CONTAINS',
  value: unknown,
  limit = 200,
): Promise<FsDoc[]> {
  const url = parentPath
    ? `${documentsBase()}/${parentPath}:runQuery`
    : `${documentsBase()}:runQuery`;
  const raw = (await firestoreFetch('POST', url, {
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
  })) as unknown as Array<Record<string, unknown>>;
  const docs: FsDoc[] = [];
  for (const row of Array.isArray(raw) ? raw : []) {
    if (row.document) docs.push(toFsDoc(row.document as Record<string, unknown>));
  }
  return docs;
}

async function queryEq(
  parentPath: string | null,
  collectionId: string,
  field: string,
  value: unknown,
  limit = 200,
): Promise<FsDoc[]> {
  return queryField(parentPath, collectionId, field, 'EQUAL', value, limit);
}

async function queryArrayContains(
  parentPath: string | null,
  collectionId: string,
  field: string,
  value: unknown,
  limit = 200,
): Promise<FsDoc[]> {
  return queryField(parentPath, collectionId, field, 'ARRAY_CONTAINS', value, limit);
}

async function listCollection(collectionPath: string, pageSize = 1000): Promise<FsDoc[]> {
  const raw = await firestoreFetch(
    'GET',
    `${documentsBase()}/${collectionPath}?pageSize=${pageSize}`,
  );
  const documents = (raw.documents ?? []) as Array<Record<string, unknown>>;
  return documents.map(toFsDoc);
}

async function commitWrites(writes: Array<Record<string, unknown>>): Promise<void> {
  await firestoreFetch('POST', `${documentsBase()}:commit`, { writes });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

interface AuthUser {
  uid: string;
  email: string;
}

interface DeviceContext {
  deviceId: string;
  ownerUid: string;
  ownerEmail: string;
  name: string;
}

const pairAttempts = new Map<string, { count: number; resetAtMs: number }>();

function pairAttemptAllowed(ip: string): boolean {
  const now = Date.now();
  const entry = pairAttempts.get(ip);
  if (!entry || entry.resetAtMs <= now) {
    pairAttempts.set(ip, { count: 1, resetAtMs: now + PAIR_ATTEMPT_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= PAIR_ATTEMPT_LIMIT;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function strArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string')
    : [];
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

async function findActiveSession(groupId: string, ownerUid: string): Promise<FsDoc | null> {
  const sessions = await queryEq(`groups/${groupId}`, 'sessions', 'groupOwnerId', ownerUid, 200);
  const active = sessions
    .filter((s) => s.data.status === 'active')
    .sort((a, b) => num(b.data.createdAt) - num(a.data.createdAt));
  return active[0] ?? null;
}

function sessionPayload(groupId: string, session: FsDoc): Record<string, unknown> {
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
  };
}

async function rotateIfDue(groupId: string, session: FsDoc): Promise<FsDoc> {
  const now = Date.now();
  const expiresAtMs = num(session.data.tokenExpiresAt);
  if (!isRotationDue(now, expiresAtMs)) return session;
  const rotationSeconds = num(session.data.rotationSeconds) || ROTATION_SECONDS;
  const nextToken = generateSecurityToken(8);
  const nextExpiry = new Date(now + (rotationSeconds + TOKEN_GRACE_SECONDS) * 1000);
  return patchDoc(session.path, {
    previousToken: str(session.data.activeToken),
    activeToken: nextToken,
    tokenExpiresAt: new Date(nextExpiry),
    updatedAt: new Date(now),
  });
}

export function registerTerminalRoutes(
  app: Express,
  deps: {
    verifyFirebaseBearerToken: (
      authHeader: string | undefined,
    ) => Promise<AuthUser | null>;
  },
): void {
  const requireConfigured = (res: Response): boolean => {
    if (isTerminalConfigured()) return true;
    res.status(503).json({ ok: false, error: 'terminal_not_configured' });
    return false;
  };

  const requireOwner = async (req: Request, res: Response): Promise<AuthUser | null> => {
    const user = await deps.verifyFirebaseBearerToken(req.header('Authorization'));
    if (!user) {
      res.status(401).json({ ok: false, error: 'unauthorized' });
      return null;
    }
    return user;
  };

  const requireDevice = async (
    req: Request,
    res: Response,
  ): Promise<DeviceContext | null> => {
    const parsed = parseDeviceToken(req.header('Authorization'));
    if (!parsed) {
      res.status(401).json({ ok: false, error: 'unauthorized' });
      return null;
    }
    const doc = await getDoc(`terminalDevices/${parsed.deviceId}`);
    if (!doc || num(doc.data.revokedAt) > 0) {
      res.status(401).json({ ok: false, error: 'unauthorized' });
      return null;
    }
    const expected = Buffer.from(str(doc.data.tokenHash), 'utf8');
    const actual = Buffer.from(sha256Hex(parsed.secret), 'utf8');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      res.status(401).json({ ok: false, error: 'unauthorized' });
      return null;
    }
    const now = Date.now();
    if (now - num(doc.data.lastSeenAt) > 60_000) {
      // Best-effort heartbeat; never block the request on it.
      void patchDoc(doc.path, { lastSeenAt: new Date(now) }).catch(() => {});
    }
    return {
      deviceId: doc.id,
      ownerUid: str(doc.data.ownerUid),
      ownerEmail: str(doc.data.ownerEmail),
      name: str(doc.data.name),
    };
  };

  const handle =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    async (req: Request, res: Response): Promise<void> => {
      try {
        await fn(req, res);
      } catch (err) {
        console.error(
          'terminal api error:',
          err instanceof Error ? err.message : 'unknown',
        );
        if (!res.headersSent) {
          res.status(502).json({ ok: false, error: 'terminal_upstream_error' });
        }
      }
    };

  // A device may operate groups its account owns or sub-owns. The group's
  // true owner uid (group.data.ownerId) stays the groupOwnerId everywhere.
  const manageableGroup = async (
    groupId: string,
    actorUid: string,
  ): Promise<FsDoc | null> => {
    if (!ID_PATTERN.test(groupId)) return null;
    const group = await getDoc(`groups/${groupId}`);
    if (!group) return null;
    const isOwner = str(group.data.ownerId) === actorUid;
    const isSubOwner = strArray(group.data.subOwnerIds).includes(actorUid);
    if (!isOwner && !isSubOwner) return null;
    return group;
  };

  // --- Pairing code issuance (web admin, Google login required) ---
  app.post(
    '/api/terminal/pairing-code',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const user = await requireOwner(req, res);
      if (!user) return;
      // Supersede any still-unused codes for this owner.
      const existing = await queryEq(null, 'devicePairingCodes', 'ownerUid', user.uid, 50);
      for (const doc of existing) {
        if (num(doc.data.usedAt) === 0 && num(doc.data.expiresAt) > Date.now()) {
          await patchDoc(doc.path, { usedAt: new Date() });
        }
      }
      const code = generatePairingCode();
      const expiresAtMs = Date.now() + PAIRING_CODE_TTL_MS;
      await createDoc('devicePairingCodes', generateSafeId('pair'), {
        codeHash: sha256Hex(`pair:${code}`),
        ownerUid: user.uid,
        ownerEmail: user.email,
        expiresAt: new Date(expiresAtMs),
        usedAt: 0,
        createdAt: new Date(),
      });
      res.json({ ok: true, code, expiresAtMs });
    }),
  );

  app.get(
    '/api/terminal/devices',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const user = await requireOwner(req, res);
      if (!user) return;
      const devices = await queryEq(null, 'terminalDevices', 'ownerUid', user.uid, 100);
      const list = devices
        .map((doc) => ({
          deviceId: doc.id,
          name: str(doc.data.name),
          createdAtMs: num(doc.data.createdAt),
          lastSeenAtMs: num(doc.data.lastSeenAt),
          revokedAtMs: num(doc.data.revokedAt),
        }))
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      res.json({ ok: true, devices: list });
    }),
  );

  app.post(
    '/api/terminal/devices/:id/revoke',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const user = await requireOwner(req, res);
      if (!user) return;
      const deviceId = String(req.params.id ?? '');
      if (!ID_PATTERN.test(deviceId)) {
        res.status(400).json({ ok: false, error: 'invalid_device' });
        return;
      }
      const doc = await getDoc(`terminalDevices/${deviceId}`);
      if (!doc || str(doc.data.ownerUid) !== user.uid) {
        res.status(404).json({ ok: false, error: 'device_not_found' });
        return;
      }
      if (num(doc.data.revokedAt) === 0) {
        await patchDoc(doc.path, { revokedAt: new Date() });
      }
      res.json({ ok: true });
    }),
  );

  // --- Pairing (terminal side, no Google credentials involved) ---
  app.post(
    '/api/terminal/pair',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      if (!pairAttemptAllowed(ip)) {
        res.status(429).json({ ok: false, error: 'too_many_attempts' });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const code = str(body.code).trim();
      const deviceName =
        str(body.deviceName).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60) ||
        'ターミナル端末';
      if (!/^[0-9]{6}$/.test(code)) {
        res.status(400).json({ ok: false, error: 'invalid_code' });
        return;
      }
      const candidates = await queryEq(
        null,
        'devicePairingCodes',
        'codeHash',
        sha256Hex(`pair:${code}`),
        10,
      );
      const now = Date.now();
      const match = candidates.find(
        (doc) => num(doc.data.usedAt) === 0 && num(doc.data.expiresAt) > now,
      );
      if (!match) {
        res.status(401).json({ ok: false, error: 'invalid_or_expired_code' });
        return;
      }
      await patchDoc(match.path, { usedAt: new Date(now) });
      const deviceId = generateSafeId('term');
      const secret = crypto.randomBytes(32).toString('base64url');
      await createDoc('terminalDevices', deviceId, {
        ownerUid: str(match.data.ownerUid),
        ownerEmail: str(match.data.ownerEmail),
        name: deviceName,
        tokenHash: sha256Hex(secret),
        createdAt: new Date(now),
        lastSeenAt: new Date(now),
        revokedAt: 0,
      });
      res.json({
        ok: true,
        deviceId,
        deviceToken: `${deviceId}.${secret}`,
        ownerEmail: str(match.data.ownerEmail),
      });
    }),
  );

  // --- Device-authenticated kiosk API ---
  app.get(
    '/api/terminal/groups',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const device = await requireDevice(req, res);
      if (!device) return;
      const [ownedGroups, subOwnedGroups] = await Promise.all([
        queryEq(null, 'groups', 'ownerId', device.ownerUid, 100),
        queryArrayContains(null, 'groups', 'subOwnerIds', device.ownerUid, 100),
      ]);
      const byId = new Map<string, FsDoc>();
      for (const group of [...ownedGroups, ...subOwnedGroups]) byId.set(group.id, group);
      const list = [];
      for (const group of byId.values()) {
        const trueOwnerId = str(group.data.ownerId);
        const active = await findActiveSession(group.id, trueOwnerId);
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
      res.json({
        ok: true,
        serverNowMs: Date.now(),
        ownerEmail: device.ownerEmail,
        groups: list,
      });
    }),
  );

  app.post(
    '/api/terminal/sessions/start',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const device = await requireDevice(req, res);
      if (!device) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const groupId = str(body.groupId).trim();
      const group = await manageableGroup(groupId, device.ownerUid);
      if (!group) {
        res.status(404).json({ ok: false, error: 'group_not_found' });
        return;
      }
      const trueOwnerId = str(group.data.ownerId);
      const existing = await findActiveSession(groupId, trueOwnerId);
      if (existing) {
        const rotated = await rotateIfDue(groupId, existing);
        res.json({
          ok: true,
          created: false,
          serverNowMs: Date.now(),
          session: sessionPayload(groupId, rotated),
        });
        return;
      }
      const now = Date.now();
      const title =
        str(body.title).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80) ||
        `出席受付 (${dateKeyTokyo(now).slice(5).replace('-', '/')})`;
      const lateAfterMs = Math.max(0, Math.floor(num(body.lateAfterMs)));
      const sessionId = generateSafeId('sess');
      const activeToken = generateSecurityToken(8);
      const sessionData: Record<string, unknown> = {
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
        requireLocation: false,
        locationLat: 35.0,
        locationLng: 139.0,
        locationRadiusMeters: 150,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      };
      await commitWrites([
        {
          update: {
            name: documentName(`groups/${groupId}/sessions/${sessionId}`),
            fields: encodeFields(sessionData),
          },
          currentDocument: { exists: false },
        },
        {
          transform: {
            document: documentName(`groups/${groupId}`),
            fieldTransforms: [
              { fieldPath: 'totalSessions', increment: { integerValue: '1' } },
              { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
            ],
          },
        },
      ]);
      const created = await getDoc(`groups/${groupId}/sessions/${sessionId}`);
      res.json({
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
    }),
  );

  app.get(
    '/api/terminal/sessions/current',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const device = await requireDevice(req, res);
      if (!device) return;
      const groupId = String(req.query.groupId ?? '').trim();
      const group = await manageableGroup(groupId, device.ownerUid);
      if (!group) {
        res.status(404).json({ ok: false, error: 'group_not_found' });
        return;
      }
      const trueOwnerId = str(group.data.ownerId);
      const groupInfo = {
        groupId,
        name: str(group.data.name),
        memberCount: num(group.data.memberCount),
        ownerId: trueOwnerId,
        role: trueOwnerId === device.ownerUid ? 'owner' : 'sub_owner',
      };
      const active = await findActiveSession(groupId, trueOwnerId);
      if (!active) {
        res.json({
          ok: true,
          serverNowMs: Date.now(),
          group: groupInfo,
          session: null,
          summary: null,
        });
        return;
      }
      const session = await rotateIfDue(groupId, active);
      const [records, members] = await Promise.all([
        queryEq(`groups/${groupId}`, 'attendance', 'sessionId', session.id, 1000),
        listCollection(`groups/${groupId}/members`, 1000),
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
      res.json({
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
    }),
  );

  app.post(
    '/api/terminal/sessions/close',
    handle(async (req, res) => {
      if (!requireConfigured(res)) return;
      const device = await requireDevice(req, res);
      if (!device) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const groupId = str(body.groupId).trim();
      const sessionId = str(body.sessionId).trim();
      const group = await manageableGroup(groupId, device.ownerUid);
      if (!group || !ID_PATTERN.test(sessionId)) {
        res.status(404).json({ ok: false, error: 'session_not_found' });
        return;
      }
      const session = await getDoc(`groups/${groupId}/sessions/${sessionId}`);
      if (!session || str(session.data.groupOwnerId) !== str(group.data.ownerId)) {
        res.status(404).json({ ok: false, error: 'session_not_found' });
        return;
      }
      if (str(session.data.status) !== 'closed') {
        await patchDoc(session.path, { status: 'closed', updatedAt: new Date() });
      }
      res.json({ ok: true, serverNowMs: Date.now() });
    }),
  );
}
