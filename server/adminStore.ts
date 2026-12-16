import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface ServerAppSettings {
  dailyFreeLimit: number;
  maxFileSizeMb: number;
  allowImageGen: boolean;
  maintenanceMode: boolean;
  updatedBy: string;
  updatedAt: string;
}

interface PersistedAdminState {
  setupPassphraseHash: string | null;
  settings: ServerAppSettings;
}

export interface AdminTokenPayload {
  role: 'admin';
  sub: 'admin';
  iat: number;
  exp: number;
}

const STATE_FILE_PATH = path.join(os.tmpdir(), 'madhu-ai-admin-state.json');
const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32);

const DEFAULT_SETTINGS: ServerAppSettings = {
  dailyFreeLimit: 1000,
  maxFileSizeMb: 10,
  allowImageGen: true,
  maintenanceMode: false,
  updatedBy: 'admin',
  updatedAt: new Date().toISOString(),
};

function getSigningSecret(): Buffer {
  const explicit = (process.env.ADMIN_SESSION_SECRET || '').trim();
  if (explicit) {
    return crypto.createHash('sha256').update(`explicit:${explicit}`).digest();
  }
  const envKey = (process.env.ADMIN_SETUP_KEY || '').trim();
  if (envKey) {
    return crypto.createHmac('sha256', 'madhu-admin-session-v2').update(envKey).digest();
  }
  return EPHEMERAL_SIGNING_SECRET;
}

function hashPasscodeScrypt(passcode: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPasscodeScrypt(passcode: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(passcode, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

class AdminOnlyStore {
  private setupPassphraseHash: string | null = null;
  private settings: ServerAppSettings = { ...DEFAULT_SETTINGS };

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(STATE_FILE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(STATE_FILE_PATH, 'utf-8')) as Partial<PersistedAdminState>;
      if (typeof raw.setupPassphraseHash === 'string' && raw.setupPassphraseHash.startsWith('scrypt$')) {
        this.setupPassphraseHash = raw.setupPassphraseHash;
      }
      if (raw.settings && typeof raw.settings === 'object') {
        this.settings = {
          dailyFreeLimit:
            typeof raw.settings.dailyFreeLimit === 'number'
              ? raw.settings.dailyFreeLimit
              : DEFAULT_SETTINGS.dailyFreeLimit,
          maxFileSizeMb:
            typeof raw.settings.maxFileSizeMb === 'number'
              ? raw.settings.maxFileSizeMb
              : DEFAULT_SETTINGS.maxFileSizeMb,
          allowImageGen:
            typeof raw.settings.allowImageGen === 'boolean'
              ? raw.settings.allowImageGen
              : DEFAULT_SETTINGS.allowImageGen,
          maintenanceMode:
            typeof raw.settings.maintenanceMode === 'boolean'
              ? raw.settings.maintenanceMode
              : DEFAULT_SETTINGS.maintenanceMode,
          updatedBy:
            typeof raw.settings.updatedBy === 'string'
              ? raw.settings.updatedBy
              : DEFAULT_SETTINGS.updatedBy,
          updatedAt:
            typeof raw.settings.updatedAt === 'string'
              ? raw.settings.updatedAt
              : DEFAULT_SETTINGS.updatedAt,
        };
      }
    } catch {
      // Ignore unavailable temp state
    }
  }

  private saveToDisk(): void {
    try {
      const payload: PersistedAdminState = {
        setupPassphraseHash: this.setupPassphraseHash,
        settings: this.settings,
      };
      fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(payload), 'utf-8');
    } catch {
      // Non-fatal on read-only filesystems
    }
  }

  isEnvKeyConfigured(): boolean {
    return Boolean(process.env.ADMIN_SETUP_KEY && process.env.ADMIN_SETUP_KEY.trim().length > 0);
  }

  setPersistedPassphraseHash(hash: string | null): void {
    if (hash && hash.startsWith('scrypt$') && this.setupPassphraseHash !== hash) {
      this.setupPassphraseHash = hash;
      this.saveToDisk();
    }
  }

  getAuthStatus(remotePassphraseHash?: string | null): {
    envKeyConfigured: boolean;
    setupRequired: boolean;
    locked: boolean;
  } {
    if (remotePassphraseHash && !this.setupPassphraseHash) {
      this.setPersistedPassphraseHash(remotePassphraseHash);
    }
    const envConfigured = this.isEnvKeyConfigured();
    const effectiveHash = this.setupPassphraseHash || remotePassphraseHash || null;
    const setupRequired = !envConfigured && !effectiveHash;
    return {
      envKeyConfigured: envConfigured,
      setupRequired,
      locked: !setupRequired,
    };
  }

  verifyAdminPasscode(passcode: string, remotePassphraseHash?: string | null): {
    ok: boolean;
    status?: number;
    error?: string;
  } {
    const provided = passcode.trim();
    if (!provided) {
      return { ok: false, status: 400, error: 'Please enter the administrator access key.' };
    }

    const envKey = (process.env.ADMIN_SETUP_KEY || '').trim();
    if (envKey) {
      const expectedDigest = crypto.createHash('sha256').update(envKey).digest();
      const providedDigest = crypto.createHash('sha256').update(provided).digest();
      if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
        return { ok: false, status: 403, error: 'Invalid administrator access key.' };
      }
      return { ok: true };
    }

    const effectiveHash = this.setupPassphraseHash || remotePassphraseHash || null;
    if (!effectiveHash) {
      return {
        ok: false,
        status: 409,
        error: 'No administrator passcode is configured yet. Complete initial admin setup first.',
      };
    }

    if (!verifyPasscodeScrypt(provided, effectiveHash)) {
      return { ok: false, status: 403, error: 'Invalid administrator passcode.' };
    }

    if (!this.setupPassphraseHash) {
      this.setPersistedPassphraseHash(effectiveHash);
    }
    return { ok: true };
  }

  claimInitialPasscode(
    passcode: string,
    remotePassphraseHash?: string | null
  ): { ok: boolean; status?: number; error?: string; hash?: string } {
    if (this.isEnvKeyConfigured()) {
      return {
        ok: false,
        status: 403,
        error: 'Administrator key is already configured in server environment secrets.',
      };
    }
    if (this.setupPassphraseHash || remotePassphraseHash) {
      return {
        ok: false,
        status: 403,
        error: 'Initial administrator passcode has already been claimed and locked.',
      };
    }
    const clean = passcode.trim();
    if (clean.length < 8) {
      return {
        ok: false,
        status: 400,
        error: 'Administrator passcode must be at least 8 characters long.',
      };
    }
    const hash = hashPasscodeScrypt(clean);
    this.setupPassphraseHash = hash;
    this.saveToDisk();
    return { ok: true, hash };
  }

  rollbackPasscodeClaim(): void {
    this.setupPassphraseHash = null;
    this.saveToDisk();
  }

  issueAdminToken(ttlSeconds = 12 * 60 * 60): { token: string; expiresAt: string } {
    const nowSec = Math.floor(Date.now() / 1000);
    const payload: AdminTokenPayload = {
      role: 'admin',
      sub: 'admin',
      iat: nowSec,
      exp: nowSec + ttlSeconds,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', getSigningSecret())
      .update(payloadB64)
      .digest('base64url');
    return {
      token: `${payloadB64}.${sigB64}`,
      expiresAt: new Date(payload.exp * 1000).toISOString(),
    };
  }

  verifyAdminToken(token: string): AdminTokenPayload | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return null;

    const expectedSig = crypto
      .createHmac('sha256', getSigningSecret())
      .update(payloadB64)
      .digest();

    let providedSig: Buffer;
    try {
      providedSig = Buffer.from(sigB64, 'base64url');
    } catch {
      return null;
    }

    if (providedSig.length !== expectedSig.length || !crypto.timingSafeEqual(providedSig, expectedSig)) {
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as AdminTokenPayload;
      if (parsed.role !== 'admin' || parsed.sub !== 'admin') return null;
      if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  getSettings(): ServerAppSettings {
    return { ...this.settings };
  }

  hydrateSettings(remote: Partial<ServerAppSettings> | null): ServerAppSettings {
    if (!remote) return this.getSettings();
    this.settings = {
      dailyFreeLimit:
        typeof remote.dailyFreeLimit === 'number' && Number.isFinite(remote.dailyFreeLimit)
          ? Math.max(1, Math.min(10000, remote.dailyFreeLimit))
          : this.settings.dailyFreeLimit,
      maxFileSizeMb:
        typeof remote.maxFileSizeMb === 'number' && Number.isFinite(remote.maxFileSizeMb)
          ? Math.max(1, Math.min(25, remote.maxFileSizeMb))
          : this.settings.maxFileSizeMb,
      allowImageGen: typeof remote.allowImageGen === 'boolean' ? remote.allowImageGen : this.settings.allowImageGen,
      maintenanceMode:
        typeof remote.maintenanceMode === 'boolean' ? remote.maintenanceMode : this.settings.maintenanceMode,
      updatedBy: typeof remote.updatedBy === 'string' ? remote.updatedBy : this.settings.updatedBy,
      updatedAt: typeof remote.updatedAt === 'string' ? remote.updatedAt : this.settings.updatedAt,
    };
    this.saveToDisk();
    return this.getSettings();
  }

  updateSettings(partial: Partial<ServerAppSettings>): ServerAppSettings {
    this.settings = {
      dailyFreeLimit:
        typeof partial.dailyFreeLimit === 'number' && Number.isFinite(partial.dailyFreeLimit)
          ? Math.max(1, Math.min(10000, partial.dailyFreeLimit))
          : this.settings.dailyFreeLimit,
      maxFileSizeMb:
        typeof partial.maxFileSizeMb === 'number' && Number.isFinite(partial.maxFileSizeMb)
          ? Math.max(1, Math.min(25, partial.maxFileSizeMb))
          : this.settings.maxFileSizeMb,
      allowImageGen: typeof partial.allowImageGen === 'boolean' ? partial.allowImageGen : this.settings.allowImageGen,
      maintenanceMode:
        typeof partial.maintenanceMode === 'boolean' ? partial.maintenanceMode : this.settings.maintenanceMode,
      updatedBy: 'admin',
      updatedAt: new Date().toISOString(),
    };
    this.saveToDisk();
    return this.getSettings();
  }
}

export const adminStore = new AdminOnlyStore();
