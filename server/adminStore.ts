import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

export interface ManagedUserRecord {
  uid: string;
  fullName: string;
  email: string;
  mobileNumber: string;
  photoURL: string;
  provider: string;
  role: 'user' | 'admin';
  accountStatus: 'active' | 'deactivated';
  emailVerified: boolean;
  createdAt: string;
  lastLogin: string;
  totalRequests: number;
  totalFilesProcessed: number;
}

export interface ServerAppSettings {
  dailyFreeLimit: number;
  maxFileSizeMb: number;
  allowImageGen: boolean;
  maintenanceMode: boolean;
  requireEmailVerification: boolean;
  updatedBy: string;
  updatedAt: string;
}

interface PersistedAdminState {
  adminUids: string[];
  adminClaimed: boolean;
  setupPassphraseHash: string | null;
  users: Record<string, ManagedUserRecord>;
  settings: ServerAppSettings;
}

const STATE_FILE_PATH = path.join(os.tmpdir(), 'madhu-ai-admin-state.json');

const DEFAULT_SETTINGS: ServerAppSettings = {
  dailyFreeLimit: 1000,
  maxFileSizeMb: 10,
  allowImageGen: true,
  maintenanceMode: false,
  requireEmailVerification: false,
  updatedBy: 'system',
  updatedAt: new Date().toISOString(),
};

class AdminAndUserStore {
  private adminUids = new Set<string>();
  private adminClaimed = false;
  private setupPassphraseHash: string | null = null;
  private users = new Map<string, ManagedUserRecord>();
  private settings: ServerAppSettings = { ...DEFAULT_SETTINGS };

  constructor() {
    this.loadFromDisk();
    const envUids = (process.env.INITIAL_ADMIN_UIDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (envUids.length > 0) {
      for (const uid of envUids) {
        this.adminUids.add(uid);
      }
      this.adminClaimed = true;
    }
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(STATE_FILE_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(STATE_FILE_PATH, 'utf-8')) as Partial<PersistedAdminState>;
      if (Array.isArray(raw.adminUids)) {
        this.adminUids = new Set(raw.adminUids.filter((id): id is string => typeof id === 'string' && id.length > 0));
      }
      if (typeof raw.adminClaimed === 'boolean') {
        this.adminClaimed = raw.adminClaimed || this.adminUids.size > 0;
      }
      if (typeof raw.setupPassphraseHash === 'string') {
        this.setupPassphraseHash = raw.setupPassphraseHash;
      }
      if (raw.users && typeof raw.users === 'object') {
        this.users = new Map(Object.entries(raw.users));
      }
      if (raw.settings && typeof raw.settings === 'object') {
        this.settings = { ...DEFAULT_SETTINGS, ...raw.settings };
      }
    } catch {
      // Ignore corrupt/unavailable temp state
    }
  }

  private saveToDisk(): void {
    try {
      const payload: PersistedAdminState = {
        adminUids: Array.from(this.adminUids),
        adminClaimed: this.adminClaimed,
        setupPassphraseHash: this.setupPassphraseHash,
        users: Object.fromEntries(this.users.entries()),
        settings: this.settings,
      };
      fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(payload), 'utf-8');
    } catch {
      // Non-fatal in read-only serverless environments
    }
  }

  isServerAdmin(uid: string): boolean {
    return this.adminUids.has(uid);
  }

  registerAdminFromPersistence(uid: string, email: string | null): void {
    this.adminUids.add(uid);
    this.adminClaimed = true;
    const existing = this.users.get(uid);
    if (existing && existing.role !== 'admin') {
      existing.role = 'admin';
      this.users.set(uid, existing);
    } else if (!existing && email) {
      const nowIso = new Date().toISOString();
      this.users.set(uid, {
        uid,
        fullName: email.split('@')[0] || 'Administrator',
        email,
        mobileNumber: '',
        photoURL: '',
        provider: 'firebase',
        role: 'admin',
        accountStatus: 'active',
        emailVerified: true,
        createdAt: nowIso,
        lastLogin: nowIso,
        totalRequests: 0,
        totalFilesProcessed: 0,
      });
    }
    this.saveToDisk();
  }

  markClaimedExternally(): void {
    this.adminClaimed = true;
    this.saveToDisk();
  }

  rollbackAdminClaim(uid: string): void {
    this.adminUids.delete(uid);
    const existing = this.users.get(uid);
    if (existing) {
      existing.role = 'user';
      this.users.set(uid, existing);
    }
    this.saveToDisk();
  }

  isSetupAvailable(): { adminClaimed: boolean; envKeyConfigured: boolean } {
    return {
      adminClaimed: this.adminClaimed,
      envKeyConfigured: Boolean(process.env.ADMIN_SETUP_KEY && process.env.ADMIN_SETUP_KEY.trim().length > 0),
    };
  }

  claimInitialAdmin(params: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
    setupKey: string;
  }): { ok: boolean; status?: number; error?: string } {
    if (this.adminClaimed) {
      return {
        ok: false,
        status: 403,
        error: 'Initial administrator setup has already been completed and locked.',
      };
    }

    if (!params.emailVerified) {
      return { ok: false, status: 403, error: 'Admin accounts require a verified email address.' };
    }

    const envKey = (process.env.ADMIN_SETUP_KEY || '').trim();
    if (!envKey) {
      return {
        ok: false,
        status: 503,
        error: 'Administrator setup key is not configured in server environment secrets.',
      };
    }

    const provided = params.setupKey.trim();
    const expectedDigest = crypto.createHash('sha256').update(envKey).digest();
    const providedDigest = crypto.createHash('sha256').update(provided).digest();
    if (!crypto.timingSafeEqual(expectedDigest, providedDigest)) {
      return { ok: false, status: 403, error: 'Invalid administrator setup key.' };
    }

    this.adminUids.add(params.uid);
    this.adminClaimed = true;

    const existing = this.users.get(params.uid);
    const nowIso = new Date().toISOString();
    this.users.set(params.uid, {
      uid: params.uid,
      fullName: existing?.fullName || params.email?.split('@')[0] || 'Administrator',
      email: existing?.email || params.email || '',
      mobileNumber: existing?.mobileNumber || '',
      photoURL: existing?.photoURL || '',
      provider: existing?.provider || 'firebase',
      role: 'admin',
      accountStatus: 'active',
      emailVerified: params.emailVerified,
      createdAt: existing?.createdAt || nowIso,
      lastLogin: nowIso,
      totalRequests: existing?.totalRequests || 0,
      totalFilesProcessed: existing?.totalFilesProcessed || 0,
    });
    this.saveToDisk();
    return { ok: true };
  }

  syncUserSession(params: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
    fullName?: string;
    mobileNumber?: string;
    photoURL?: string;
    provider?: string;
  }): ManagedUserRecord {
    const existing = this.users.get(params.uid);
    const nowIso = new Date().toISOString();
    const isAdmin = this.adminUids.has(params.uid);

    // Never accept role or accountStatus from client input
    const next: ManagedUserRecord = {
      uid: params.uid,
      fullName: (params.fullName || existing?.fullName || params.email?.split('@')[0] || 'Madhu User').slice(0, 120),
      email: (params.email || existing?.email || '').slice(0, 200),
      mobileNumber: (params.mobileNumber !== undefined ? params.mobileNumber : existing?.mobileNumber || '').slice(0, 30),
      photoURL: (params.photoURL !== undefined ? params.photoURL : existing?.photoURL || '').slice(0, 8000),
      provider: (params.provider || existing?.provider || 'password').slice(0, 40),
      role: isAdmin ? 'admin' : 'user',
      accountStatus: existing?.accountStatus || 'active',
      emailVerified: params.emailVerified,
      createdAt: existing?.createdAt || nowIso,
      lastLogin: nowIso,
      totalRequests: existing?.totalRequests || 0,
      totalFilesProcessed: existing?.totalFilesProcessed || 0,
    };

    this.users.set(params.uid, next);
    this.saveToDisk();
    return next;
  }

  getUser(uid: string): ManagedUserRecord | undefined {
    return this.users.get(uid);
  }

  isUserDeactivated(uid: string): boolean {
    const record = this.users.get(uid);
    return record?.accountStatus === 'deactivated';
  }

  recordUserActivity(uid: string, filesDelta = 0): void {
    const existing = this.users.get(uid);
    if (!existing) return;
    existing.totalRequests += 1;
    existing.totalFilesProcessed += filesDelta;
    this.users.set(uid, existing);
    this.saveToDisk();
  }

  listUsers(): ManagedUserRecord[] {
    return Array.from(this.users.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  setUserAccountStatus(targetUid: string, status: 'active' | 'deactivated', actingAdminUid: string): { ok: boolean; error?: string; user?: ManagedUserRecord } {
    if (targetUid === actingAdminUid && status === 'deactivated') {
      return { ok: false, error: 'You cannot deactivate your own active administrator account.' };
    }
    const existing = this.users.get(targetUid);
    if (!existing) {
      return { ok: false, error: 'User record not found.' };
    }
    existing.accountStatus = status;
    this.users.set(targetUid, existing);
    this.saveToDisk();
    return { ok: true, user: existing };
  }

  getSettings(): ServerAppSettings {
    return { ...this.settings };
  }

  updateSettings(partial: Partial<ServerAppSettings>, adminUid: string): ServerAppSettings {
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
      requireEmailVerification:
        typeof partial.requireEmailVerification === 'boolean'
          ? partial.requireEmailVerification
          : this.settings.requireEmailVerification,
      updatedBy: adminUid,
      updatedAt: new Date().toISOString(),
    };
    this.saveToDisk();
    return this.getSettings();
  }
}

export const adminStore = new AdminAndUserStore();
