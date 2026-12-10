import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { QuestionRecord } from '../types/exam';

export type AllowedFirestoreCollection = 'importJobs' | 'questions' | 'subjects';

const ALLOWED_COLLECTIONS = new Set<AllowedFirestoreCollection>([
  'importJobs',
  'questions',
  'subjects',
]);

// Strict allowlist for Firestore document IDs (prevents path traversal or query injection)
const SAFE_DOC_ID_REGEX = /^[A-Za-z0-9_.-]{1,128}$/;

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

let cachedConfig: { projectId: string; databaseId: string } | null = null;

function loadFirebaseAppletConfigJson(): FirebaseAppletConfig | null {
  // 1. Static module resolution via createRequire so serverless bundlers (Vercel NFT) trace the JSON file
  try {
    const require = createRequire(import.meta.url);
    const loaded = require('../../firebase-applet-config.json') as FirebaseAppletConfig;
    if (loaded && typeof loaded === 'object') {
      return loaded;
    }
  } catch {
    // Fall through to filesystem resolution
  }

  // 2. Filesystem fallback across module directory and process.cwd()
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidatePaths = [
    path.resolve(moduleDir, '../../firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];

  for (const configPath of candidatePaths) {
    try {
      if (!fs.existsSync(configPath)) continue;
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as FirebaseAppletConfig;
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    } catch {
      // Try next candidate path
    }
  }

  return null;
}

export function getFirestoreRestConfig(): { projectId: string; databaseId: string } | null {
  if (cachedConfig) return cachedConfig;
  const parsed = loadFirebaseAppletConfigJson();
  if (!parsed) return null;
  const projectId = parsed.projectId?.trim();
  const databaseId = parsed.firestoreDatabaseId?.trim();
  // Never silently fall back to "(default)" — SRMCOP ExamSuite strictly uses its named Firestore database
  if (!projectId || !databaseId) return null;
  cachedConfig = { projectId, databaseId };
  return cachedConfig;
}

export function validateFirestoreDocId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  if (id === '.' || id === '..' || id.includes('..')) return false;
  return SAFE_DOC_ID_REGEX.test(id);
}

export function validateAllowedCollection(
  collection: string
): collection is AllowedFirestoreCollection {
  return ALLOWED_COLLECTIONS.has(collection as AllowedFirestoreCollection);
}

export type FirestoreRestValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

export function toFirestoreValue(value: unknown): FirestoreRestValue {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (Array.isArray(value)) {
    const values = value
      .filter((item) => item !== undefined)
      .map((item) => toFirestoreValue(item));
    return { arrayValue: values.length > 0 ? { values } : {} };
  }
  if (typeof value === 'object') {
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function toFirestoreFields(
  record: Record<string, unknown>
): Record<string, FirestoreRestValue> {
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [k, v] of Object.entries(record)) {
    if (v === undefined) continue;
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreValue(value: FirestoreRestValue | undefined): unknown {
  if (!value || typeof value !== 'object') return null;
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('stringValue' in value) return String(value.stringValue);
  if ('timestampValue' in value) return String(value.timestampValue);
  if ('arrayValue' in value) {
    const vals = value.arrayValue?.values;
    return Array.isArray(vals) ? vals.map((item) => fromFirestoreValue(item)) : [];
  }
  if ('mapValue' in value) {
    const out: Record<string, unknown> = {};
    const fields = value.mapValue?.fields;
    if (fields && typeof fields === 'object') {
      for (const [k, v] of Object.entries(fields)) {
        out[k] = fromFirestoreValue(v);
      }
    }
    return out;
  }
  return null;
}

export function fromFirestoreDocument<T>(doc: {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
}): T {
  const out: Record<string, unknown> = {};
  if (doc.fields && typeof doc.fields === 'object') {
    for (const [k, v] of Object.entries(doc.fields)) {
      out[k] = fromFirestoreValue(v);
    }
  }
  if (!out.id && typeof doc.name === 'string') {
    const segments = doc.name.split('/');
    const last = segments[segments.length - 1];
    if (last) out.id = last;
  }
  return out as T;
}

function buildDocumentsBaseUrl(): string | null {
  const cfg = getFirestoreRestConfig();
  if (!cfg) return null;
  const encProject = encodeURIComponent(cfg.projectId);
  const encDb = encodeURIComponent(cfg.databaseId);
  return `https://firestore.googleapis.com/v1/projects/${encProject}/databases/${encDb}/documents`;
}

export async function getFirestoreDoc<T>(
  collection: AllowedFirestoreCollection,
  docId: string,
  idToken: string
): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string }> {
  if (!validateAllowedCollection(collection)) {
    return { ok: false, status: 400, error: 'Unsupported collection.' };
  }
  if (!validateFirestoreDocId(docId)) {
    return { ok: false, status: 400, error: 'Invalid document ID.' };
  }
  const baseUrl = buildDocumentsBaseUrl();
  if (!baseUrl) {
    return { ok: false, status: 500, error: 'Firestore configuration not found.' };
  }

  const url = `${baseUrl}/${collection}/${encodeURIComponent(docId)}`;
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      let msg = `Firestore GET failed with status ${resp.status}`;
      try {
        const errJson = (await resp.json()) as { error?: { message?: string } };
        if (errJson.error?.message) msg = errJson.error.message;
      } catch {
        // ignore JSON parse failure
      }
      return { ok: false, status: resp.status, error: msg };
    }
    const raw = (await resp.json()) as {
      name?: string;
      fields?: Record<string, FirestoreRestValue>;
    };
    return { ok: true, data: fromFirestoreDocument<T>(raw) };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : 'Network error reaching Firestore.',
    };
  }
}

export async function patchFirestoreDoc(
  collection: AllowedFirestoreCollection,
  docId: string,
  fields: Record<string, unknown>,
  fieldPaths: string[],
  idToken: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!validateAllowedCollection(collection)) {
    return { ok: false, status: 400, error: 'Unsupported collection.' };
  }
  if (!validateFirestoreDocId(docId)) {
    return { ok: false, status: 400, error: 'Invalid document ID.' };
  }
  const baseUrl = buildDocumentsBaseUrl();
  if (!baseUrl) {
    return { ok: false, status: 500, error: 'Firestore configuration not found.' };
  }

  const params = new URLSearchParams();
  for (const fp of fieldPaths) {
    if (/^[A-Za-z0-9_.]+$/.test(fp)) {
      params.append('updateMask.fieldPaths', fp);
    }
  }
  const query = params.toString();
  const url = `${baseUrl}/${collection}/${encodeURIComponent(docId)}${query ? `?${query}` : ''}`;

  try {
    const resp = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        fields: toFirestoreFields(fields),
      }),
    });
    if (!resp.ok) {
      let msg = `Firestore PATCH failed with status ${resp.status}`;
      try {
        const errJson = (await resp.json()) as { error?: { message?: string } };
        if (errJson.error?.message) msg = errJson.error.message;
      } catch {
        // ignore JSON parse failure
      }
      return { ok: false, status: resp.status, error: msg };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: err instanceof Error ? err.message : 'Network error writing to Firestore.',
    };
  }
}

export async function queryQuestionsBySubject(
  subjectId: string,
  idToken: string,
  limitCount = 250
): Promise<QuestionRecord[]> {
  if (!validateFirestoreDocId(subjectId)) return [];
  const baseUrl = buildDocumentsBaseUrl();
  if (!baseUrl) return [];

  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limitCount)));
  const url = `${baseUrl}:runQuery`;
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'questions' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'subjectId' },
              op: 'EQUAL',
              value: { stringValue: subjectId },
            },
          },
          limit: boundedLimit,
        },
      }),
    });
    if (!resp.ok) return [];
    const rows = (await resp.json()) as Array<{
      document?: { name?: string; fields?: Record<string, FirestoreRestValue> };
    }>;
    const result: QuestionRecord[] = [];
    for (const row of rows) {
      if (row.document?.fields) {
        result.push(fromFirestoreDocument<QuestionRecord>(row.document));
      }
    }
    return result;
  } catch {
    return [];
  }
}
