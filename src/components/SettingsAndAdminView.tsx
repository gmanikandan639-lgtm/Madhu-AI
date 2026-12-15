import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Sun,
  Moon,
  Save,
  ShieldCheck,
  RefreshCw,
  LogOut,
  User as UserIcon,
  Mail,
  Phone,
  KeyRound,
  Camera,
  CheckCircle2,
  AlertCircle,
  Users,
  UserX,
  UserCheck,
  ShieldAlert,
} from 'lucide-react';
import type { AppConfigRecord, UserProfileRecord } from '../services/firestoreService';
import { updateUserProfileDetails } from '../services/firestoreService';
import {
  fetchAdminMetricsApi,
  fetchAdminUsersApi,
  setupInitialAdminApi,
  syncAuthSessionApi,
  toggleUserAccountStatusApi,
  updateAdminRateConfigApi,
  type ManagedUserRecord,
  type UsageInfo,
} from '../services/apiClient';
import {
  changeUserPasswordWithReauth,
  getAuthProviderLabel,
  logoutUser,
  refreshCurrentUser,
  requestEmailChangeWithReauth,
  resendVerificationEmail,
  updateFirebaseDisplayProfile,
} from '../services/firebase';

interface SettingsViewProps {
  mode: 'profile' | 'settings' | 'admin';
  user: User;
  profile: UserProfileRecord | null;
  serverUser: ManagedUserRecord | null;
  setupStatus: { adminClaimed: boolean; envKeyConfigured: boolean };
  theme: 'dark' | 'light';
  onToggleTheme: (t: 'dark' | 'light') => void;
  preferredLanguage: string;
  onChangeLanguage: (lang: string) => void;
  usage: UsageInfo | null;
  appConfig: AppConfigRecord;
  onConfigUpdated: (cfg: AppConfigRecord) => void;
  onSessionRefresh: () => Promise<void> | void;
  onLogout: () => Promise<void> | void;
  isAdmin: boolean;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validateMobileNumber(raw: string): boolean {
  if (!raw.trim()) return true; // optional for Google sign-in until user adds one
  const digits = raw.replace(/[\s\-().+]/g, '');
  return /^\d{10,15}$/.test(digits);
}

function formatDateDisplay(value?: string | number | null): string {
  if (!value) return '—';
  const d = typeof value === 'number' ? new Date(value) : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function compressPhotoToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid image.'));
      img.onload = () => {
        const size = 144;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        const dx = (size - w) / 2;
        const dy = (size - h) / 2;
        ctx.drawImage(img, dx, dy, w, h);
        const out = canvas.toDataURL('image/jpeg', 0.72);
        if (out.length > 7800) {
          resolve(canvas.toDataURL('image/jpeg', 0.45).slice(0, 7900));
        } else {
          resolve(out);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export const SettingsAndAdminView: React.FC<SettingsViewProps> = ({
  mode,
  user,
  profile,
  serverUser,
  setupStatus,
  theme,
  onToggleTheme,
  preferredLanguage,
  onChangeLanguage,
  usage,
  appConfig,
  onConfigUpdated,
  onSessionRefresh,
  onLogout,
  isAdmin,
}) => {
  // Profile fields
  const [fullName, setFullName] = useState(
    profile?.fullName || serverUser?.fullName || user.displayName || ''
  );
  const [mobileNumber, setMobileNumber] = useState(
    profile?.mobileNumber || serverUser?.mobileNumber || ''
  );
  const [photoURL, setPhotoURL] = useState(
    profile?.photoURL || serverUser?.photoURL || user.photoURL || ''
  );
  const [savingProfile, setSavingProfile] = useState(false);

  // Email change fields
  const [newEmail, setNewEmail] = useState('');
  const [emailCurrentPassword, setEmailCurrentPassword] = useState('');
  const [savingEmail, setSavingEmail] = useState(false);

  // Password change fields
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Admin setup key
  const [adminSetupKey, setAdminSetupKey] = useState('');
  const [claimingAdmin, setClaimingAdmin] = useState(false);

  const [msg, setMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  // Admin management state
  const [dailyFreeLimit, setDailyFreeLimit] = useState(appConfig.dailyFreeLimit);
  const [maxFileSizeMb, setMaxFileSizeMb] = useState(appConfig.maxFileSizeMb);
  const [allowImageGen, setAllowImageGen] = useState(appConfig.allowImageGen);
  const [maintenanceMode, setMaintenanceMode] = useState(appConfig.maintenanceMode);
  const [requireEmailVerification, setRequireEmailVerification] = useState(
    appConfig.requireEmailVerification
  );
  const [burstPerMinute, setBurstPerMinute] = useState(12);
  const [serverMetrics, setServerMetrics] = useState<{
    totalServerRequests: number;
    totalFilesProcessed: number;
    totalErrors: number;
    activeUsersToday: number;
    totalRegisteredUsers: number;
    activeAccounts: number;
    deactivatedAccounts: number;
  } | null>(null);
  const [adminUsers, setAdminUsers] = useState<ManagedUserRecord[]>([]);
  const [loadingAdmin, setLoadingAdmin] = useState(false);
  const [updatingUid, setUpdatingUid] = useState<string | null>(null);

  const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
  const providerDisplay =
    getAuthProviderLabel(user) === 'google.com' ? 'Google Account' : 'Email & Password';

  useEffect(() => {
    setFullName(profile?.fullName || serverUser?.fullName || user.displayName || '');
    setMobileNumber(profile?.mobileNumber || serverUser?.mobileNumber || '');
    setPhotoURL(profile?.photoURL || serverUser?.photoURL || user.photoURL || '');
  }, [profile, serverUser, user]);

  useEffect(() => {
    setDailyFreeLimit(appConfig.dailyFreeLimit);
    setMaxFileSizeMb(appConfig.maxFileSizeMb);
    setAllowImageGen(appConfig.allowImageGen);
    setMaintenanceMode(appConfig.maintenanceMode);
    setRequireEmailVerification(appConfig.requireEmailVerification);
  }, [appConfig]);

  useEffect(() => {
    setMsg(null);
    setErrorMsg(null);
  }, [mode]);

  const loadAdminData = async () => {
    if (!isAdmin) return;
    setLoadingAdmin(true);
    setErrorMsg(null);
    try {
      const [metricsRes, usersRes] = await Promise.all([
        fetchAdminMetricsApi(),
        fetchAdminUsersApi(),
      ]);
      setServerMetrics(metricsRes);
      if (metricsRes.rateConfig) {
        setBurstPerMinute(metricsRes.rateConfig.burstPerMinute || 12);
      }
      if (metricsRes.settings) {
        setDailyFreeLimit(metricsRes.settings.dailyFreeLimit);
        setMaxFileSizeMb(metricsRes.settings.maxFileSizeMb);
        setAllowImageGen(metricsRes.settings.allowImageGen);
        setMaintenanceMode(metricsRes.settings.maintenanceMode);
        setRequireEmailVerification(metricsRes.settings.requireEmailVerification);
      }
      setAdminUsers(usersRes.users);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load admin metrics and users.');
    } finally {
      setLoadingAdmin(false);
    }
  };

  useEffect(() => {
    if (mode === 'admin' && isAdmin) {
      void loadAdminData();
    }
  }, [mode, isAdmin]);

  const handlePhotoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const dataUrl = await compressPhotoToDataUrl(file);
      setPhotoURL(dataUrl);
      setMsg('Profile photo prepared. Click "Save Profile" to apply.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not process selected photo.');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErrorMsg(null);

    const trimmedName = fullName.trim();
    const trimmedMobile = mobileNumber.trim();
    const trimmedPhoto = photoURL.trim();

    if (trimmedName.length < 2) {
      setErrorMsg('Full Name must be at least 2 characters.');
      return;
    }
    if (!validateMobileNumber(trimmedMobile)) {
      setErrorMsg('Please enter a valid mobile number (10 to 15 digits).');
      return;
    }
    if (trimmedPhoto.length > 8000) {
      setErrorMsg('Profile photo data exceeds maximum size limit. Please upload a smaller image.');
      return;
    }

    setSavingProfile(true);
    try {
      await updateFirebaseDisplayProfile({
        fullName: trimmedName,
        photoURL: trimmedPhoto || undefined,
      });
      await updateUserProfileDetails(user.uid, {
        fullName: trimmedName,
        mobileNumber: trimmedMobile,
        photoURL: trimmedPhoto,
        preferredLanguage,
        theme,
      });
      await syncAuthSessionApi({
        fullName: trimmedName,
        mobileNumber: trimmedMobile,
        photoURL: trimmedPhoto,
        forceRefresh: true,
      });
      await onSessionRefresh();
      setMsg('Profile details updated and synced successfully.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleEmailChangeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErrorMsg(null);

    const trimmedNewEmail = newEmail.trim();
    if (!EMAIL_REGEX.test(trimmedNewEmail)) {
      setErrorMsg('Please enter a valid new email address.');
      return;
    }
    if (trimmedNewEmail.toLowerCase() === (user.email || '').toLowerCase()) {
      setErrorMsg('New email matches your current email address.');
      return;
    }
    if (!emailCurrentPassword) {
      setErrorMsg('Please enter your current password to verify your identity.');
      return;
    }

    setSavingEmail(true);
    try {
      await requestEmailChangeWithReauth(emailCurrentPassword, trimmedNewEmail);
      setNewEmail('');
      setEmailCurrentPassword('');
      setMsg(
        `Verification link sent to ${trimmedNewEmail}. Your email will update automatically once you confirm the link.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to initiate email update.');
    } finally {
      setSavingEmail(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErrorMsg(null);

    if (!currentPassword) {
      setErrorMsg('Please enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setErrorMsg('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setErrorMsg('New password and confirmation do not match.');
      return;
    }

    setSavingPassword(true);
    try {
      await changeUserPasswordWithReauth(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setMsg('Your password has been updated successfully.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to change password.');
    } finally {
      setSavingPassword(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    setErrorMsg(null);
    setClaimingAdmin(true);
    try {
      await refreshCurrentUser();
      await setupInitialAdminApi(adminSetupKey);
      setAdminSetupKey('');
      await onSessionRefresh();
      setMsg('Administrator access verified and enabled for your account.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to verify administrator setup.');
    } finally {
      setClaimingAdmin(false);
    }
  };

  const handleToggleUserStatus = async (target: ManagedUserRecord) => {
    const nextStatus = target.accountStatus === 'active' ? 'deactivated' : 'active';
    setMsg(null);
    setErrorMsg(null);
    setUpdatingUid(target.uid);
    try {
      await toggleUserAccountStatusApi(target.uid, nextStatus);
      setAdminUsers((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, accountStatus: nextStatus } : u))
      );
      setMsg(
        `${target.fullName || target.email} account is now ${
          nextStatus === 'active' ? 'Active' : 'Deactivated'
        }.`
      );
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update user account status.');
    } finally {
      setUpdatingUid(null);
    }
  };

  const handleSaveAdminConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setMsg(null);
    setErrorMsg(null);
    try {
      const res = await updateAdminRateConfigApi({
        userDailyLimit: Number(dailyFreeLimit),
        guestHourlyLimit: 0,
        burstPerMinute: Number(burstPerMinute),
        maxFileSizeMb: Number(maxFileSizeMb),
        allowImageGen,
        maintenanceMode,
        requireEmailVerification,
      });
      onConfigUpdated({
        dailyFreeLimit: res.settings.dailyFreeLimit,
        maxFileSizeMb: res.settings.maxFileSizeMb,
        allowImageGen: res.settings.allowImageGen,
        maintenanceMode: res.settings.maintenanceMode,
        requireEmailVerification: res.settings.requireEmailVerification,
        updatedBy: res.settings.updatedBy,
      });
      setMsg('Application settings and server policies updated.');
      await loadAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update configuration.');
    }
  };

  if (mode === 'admin') {
    if (!isAdmin) {
      return (
        <div className="flex-1 p-8 flex items-center justify-center">
          <div className="max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-6 text-center space-y-2">
            <ShieldCheck className="w-8 h-8 mx-auto text-slate-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Admin Access Restricted
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Only authorized server-verified administrators can view registered users and modify system policies.
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                Admin Dashboard
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Manage registered users, account status, usage statistics, and Madhu AI security policies.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadAdminData()}
              disabled={loadingAdmin}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAdmin ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {msg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{msg}</span>
            </div>
          )}

          {/* Usage Statistics */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Registered Users</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.totalRegisteredUsers ?? adminUsers.length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Active Accounts</div>
              <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-1">
                {serverMetrics?.activeAccounts ??
                  adminUsers.filter((u) => u.accountStatus === 'active').length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Deactivated</div>
              <div className="text-2xl font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-1">
                {serverMetrics?.deactivatedAccounts ??
                  adminUsers.filter((u) => u.accountStatus === 'deactivated').length}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Total AI Requests</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.totalServerRequests ?? 0}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-4">
              <div className="text-xs text-slate-500 dark:text-slate-400">Files Processed</div>
              <div className="text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-1">
                {serverMetrics?.totalFilesProcessed ?? 0}
              </div>
            </div>
          </div>

          {/* Registered Users Management Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <Users className="w-4 h-4 text-indigo-500" />
                Registered Users ({adminUsers.length})
              </div>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Deactivated accounts are immediately blocked from API &amp; dashboard access.
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-900/40">
                    <th className="py-3 px-4 font-semibold">User</th>
                    <th className="py-3 px-4 font-semibold">Mobile &amp; Provider</th>
                    <th className="py-3 px-4 font-semibold">Registered</th>
                    <th className="py-3 px-4 font-semibold">Last Login</th>
                    <th className="py-3 px-4 font-semibold">Requests</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {adminUsers.map((u) => {
                    const isSelf = u.uid === user.uid;
                    const isActive = u.accountStatus === 'active';
                    return (
                      <tr key={u.uid} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            {u.fullName}
                            {u.role === 'admin' && (
                              <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-[10px] font-semibold">
                                Admin
                              </span>
                            )}
                          </div>
                          <div className="text-slate-500 dark:text-slate-400">{u.email}</div>
                          <div className="text-[10px] text-slate-400 font-mono">UID: {u.uid}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                          <div>{u.mobileNumber || '—'}</div>
                          <div className="text-[11px] text-slate-400">
                            {u.provider === 'google.com' ? 'Google' : 'Email/Password'} ·{' '}
                            {u.emailVerified ? 'Verified' : 'Unverified'}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateDisplay(u.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateDisplay(u.lastLogin)}
                        </td>
                        <td className="py-3 px-4 tabular-nums text-slate-700 dark:text-slate-300">
                          {u.totalRequests}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                              isActive
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-red-500/15 text-red-700 dark:text-red-300'
                            }`}
                          >
                            {isActive ? 'Active' : 'Deactivated'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {isSelf ? (
                            <span className="text-[11px] text-slate-400">Current Admin</span>
                          ) : (
                            <button
                              type="button"
                              disabled={updatingUid === u.uid}
                              onClick={() => void handleToggleUserStatus(u)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-50 ${
                                isActive
                                  ? 'border-red-300 dark:border-red-900/70 text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/30'
                                  : 'border-emerald-300 dark:border-emerald-900/70 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30'
                              }`}
                            >
                              {isActive ? (
                                <>
                                  <UserX className="w-3.5 h-3.5" />
                                  Deactivate
                                </>
                              ) : (
                                <>
                                  <UserCheck className="w-3.5 h-3.5" />
                                  Activate
                                </>
                              )}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Admin Application Settings */}
          <form
            onSubmit={handleSaveAdminConfig}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Application Settings &amp; Security Policy
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  User Daily Request Cap
                </label>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={dailyFreeLimit}
                  onChange={(e) => setDailyFreeLimit(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Burst Guard / Minute
                </label>
                <input
                  type="number"
                  min={2}
                  max={60}
                  value={burstPerMinute}
                  onChange={(e) => setBurstPerMinute(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Max File Size (MB)
                </label>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={maxFileSizeMb}
                  onChange={(e) => setMaxFileSizeMb(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-6 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowImageGen}
                  onChange={(e) => setAllowImageGen(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                Allow AI Image Generation
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={requireEmailVerification}
                  onChange={(e) => setRequireEmailVerification(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                Require Email Verification Before Dashboard Access
              </label>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={maintenanceMode}
                  onChange={(e) => setMaintenanceMode(e.target.checked)}
                  className="rounded text-indigo-600"
                />
                Maintenance Mode Notice
              </label>
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium"
            >
              <Save className="w-3.5 h-3.5" />
              Save Application Settings
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (mode === 'profile') {
    const initialLetter = (fullName || user.email || 'M').trim().charAt(0).toUpperCase();

    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                My Profile
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                Manage your personal details, profile photo, verified email address, and password.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void onLogout()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {msg && (
            <div className="flex items-start gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{msg}</span>
            </div>
          )}

          {/* Account Summary & Metadata */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="relative shrink-0">
                {photoURL ? (
                  <img
                    src={photoURL}
                    alt={fullName || 'Profile'}
                    referrerPolicy="no-referrer"
                    className="w-16 h-16 rounded-2xl object-cover border border-slate-300 dark:border-slate-700"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-700 flex items-center justify-center text-white text-xl font-bold">
                    {initialLetter}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  aria-label="Upload profile photo"
                  className="absolute -bottom-1.5 -right-1.5 p-1.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white shadow"
                >
                  <Camera className="w-3.5 h-3.5" />
                </button>
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoFileChange}
                  className="hidden"
                />
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    {fullName || 'Madhu User'}
                  </h2>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium">
                    {(serverUser?.accountStatus || profile?.accountStatus || 'active') === 'active'
                      ? 'Active'
                      : 'Deactivated'}
                  </span>
                  {isAdmin && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium">
                      Administrator
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400 break-all">
                  User ID: <span className="font-mono">{user.uid}</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
              <div>
                <div className="text-slate-400">Authentication Provider</div>
                <div className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                  {providerDisplay}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Registration Date</div>
                <div className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                  {formatDateDisplay(serverUser?.createdAt || profile?.createdAtMs)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Last Login</div>
                <div className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                  {formatDateDisplay(serverUser?.lastLogin || profile?.lastLoginMs)}
                </div>
              </div>
            </div>
          </div>

          {/* Edit Personal Details */}
          <form
            onSubmit={handleSaveProfile}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <UserIcon className="w-4 h-4 text-indigo-500" />
              Personal Information
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Mobile Number
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Profile Photo URL (or click camera icon above to upload)
              </label>
              <input
                type="text"
                value={photoURL}
                onChange={(e) => setPhotoURL(e.target.value)}
                placeholder="https://example.com/avatar.jpg"
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium"
            >
              <Save className="w-3.5 h-3.5" />
              {savingProfile ? 'Saving Profile...' : 'Save Profile'}
            </button>
          </form>

          {/* Email Address & Verification */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Mail className="w-4 h-4 text-indigo-500" />
                Email Address
              </h2>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                  user.emailVerified
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                }`}
              >
                {user.emailVerified ? 'Verified' : 'Not Verified'}
              </span>
            </div>

            <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
              <span>
                Current Email: <strong className="text-slate-900 dark:text-white">{user.email}</strong>
              </span>
              {!user.emailVerified && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      resendVerificationEmail()
                        .then(() => setMsg('Verification email resent. Check your inbox.'))
                        .catch((e) => setErrorMsg(e instanceof Error ? e.message : 'Failed to send email.'))
                    }
                    className="text-indigo-600 dark:text-indigo-400 font-medium hover:underline"
                  >
                    Resend Verification Link
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      refreshCurrentUser()
                        .then(() => onSessionRefresh())
                        .then(() => setMsg('Verification status refreshed.'))
                    }
                    className="text-slate-600 dark:text-slate-300 font-medium hover:underline"
                  >
                    Refresh Status
                  </button>
                </div>
              )}
            </div>

            {hasPasswordProvider && (
              <form onSubmit={handleEmailChangeSubmit} className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
                  Update Email Address (requires password verification &amp; email confirmation)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="New email address"
                    className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <input
                    type="password"
                    value={emailCurrentPassword}
                    onChange={(e) => setEmailCurrentPassword(e.target.value)}
                    placeholder="Current password to confirm"
                    className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingEmail}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 disabled:opacity-50"
                >
                  {savingEmail ? 'Sending Verification...' : 'Send Email Update Link'}
                </button>
              </form>
            )}
          </div>

          {/* Change Password */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-indigo-500" />
              Change Password
            </h2>

            {!hasPasswordProvider ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                You signed in using Google Authentication. Password security is managed directly through your Google account.
              </p>
            ) : (
              <form onSubmit={handleChangePassword} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Current password"
                    autoComplete="current-password"
                    className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="New password (8+ chars)"
                    autoComplete="new-password"
                    minLength={8}
                    className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <input
                    type="password"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder="Confirm new password"
                    autoComplete="new-password"
                    minLength={8}
                    className="px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 text-xs font-medium disabled:opacity-50"
                >
                  {savingPassword ? 'Updating Password...' : 'Update Password'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  // User Settings View
  const used = usage?.dailyUsed ?? 0;

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="border-b border-slate-200 dark:border-slate-800 pb-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
            Settings &amp; Preferences
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
            Configure theme, preferred output language, and review your Madhu AI access tier.
          </p>
        </div>

        {errorMsg && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {msg && (
          <div className="flex items-start gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{msg}</span>
          </div>
        )}

        {/* Usage Information */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              Access Tier (Signed-In Unlimited Access)
            </span>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {used} requests today · Unlimited
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Authenticated users receive full access across writing, translation, Excel formulas, reports, PDF Studio, and saved documents. Maximum upload size: {appConfig.maxFileSizeMb} MB.
          </p>
        </div>

        {/* Appearance & Language */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Appearance &amp; Language
          </h2>
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-200">Theme</div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Switch between Deep Navy Dark and Crisp Light mode
              </div>
            </div>
            <div className="flex gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => onToggleTheme('dark')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                  theme === 'dark'
                    ? 'bg-slate-800 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Moon className="w-3.5 h-3.5" />
                Dark
              </button>
              <button
                type="button"
                onClick={() => onToggleTheme('light')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium ${
                  theme === 'light'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Sun className="w-3.5 h-3.5" />
                Light
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800">
            <div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Preferred Output Language
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Default language when not specified in your prompt
              </div>
            </div>
            <select
              value={preferredLanguage}
              onChange={(e) => onChangeLanguage(e.target.value)}
              className="px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
            >
              <option value="Auto">Auto (Match Prompt)</option>
              <option value="English">English</option>
              <option value="Tamil">Tamil</option>
              <option value="Hindi">Hindi</option>
              <option value="Telugu">Telugu</option>
              <option value="Malayalam">Malayalam</option>
            </select>
          </div>
        </div>

        {/* Initial Administrator Setup (only when server has not claimed initial admin yet) */}
        {!isAdmin && !setupStatus.adminClaimed && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <ShieldAlert className="w-4 h-4 text-indigo-500" />
              Administrator Initialization
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              No administrator has been registered on this environment yet. Claiming initial admin access is permitted once and verified strictly against the server environment secret.
            </p>
            {!setupStatus.envKeyConfigured ? (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                The administrator setup secret is not yet configured on this server. Add it in AI Studio{' '}
                <strong>Settings → Secrets</strong> (for preview) or Vercel{' '}
                <strong>Project Settings → Environment Variables</strong> (for production), then reload.
              </div>
            ) : !user.emailVerified ? (
              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-200">
                Verify your email address first in My Profile before claiming administrator access.
              </div>
            ) : (
              <form onSubmit={handleClaimAdmin} className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="password"
                  value={adminSetupKey}
                  onChange={(e) => setAdminSetupKey(e.target.value)}
                  placeholder="Enter server administrator setup key"
                  autoComplete="off"
                  required
                  className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
                <button
                  type="submit"
                  disabled={claimingAdmin}
                  className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium disabled:opacity-50 whitespace-nowrap"
                >
                  {claimingAdmin ? 'Verifying...' : 'Initialize Admin Access'}
                </button>
              </form>
            )}
          </div>
        )}

        {/* Session Actions */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] p-5 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-slate-900 dark:text-white">Active Session</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Signed in as {user.email}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void (onLogout ? onLogout() : logoutUser())}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};
