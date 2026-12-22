import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Download,
  FolderSync,
  RefreshCw,
  Save,
  Sliders,
  Upload,
  User,
  Volume2,
  AlertCircle,
} from 'lucide-react';
import type {
  AppSettingsDTO,
  Language,
  RequeueMode,
  SyncBackupPayload,
  SyncProvider,
  TodayLangProgressDTO,
  TodayProgressDTO,
} from '../../shared/types';
import { api } from '../lib/api';
import { isNativeAndroid } from '../lib/platform';
import { uint8ToBase64 } from '../lib/sql-js-adapter';
import { toast } from '../lib/toast';
import { setTtsRate, speakFullSentence } from '../lib/tts';

interface SettingsViewProps {
  settings: AppSettingsDTO | null;
  todayProgress: TodayProgressDTO | null;
  onSettingsUpdated: (
    nextSettings: AppSettingsDTO,
    nextProgress: TodayProgressDTO
  ) => void;
  onDataChanged: () => void;
  onManualSyncNow: () => Promise<void>;
  onPreviewSyncNow: () => Promise<void>;
  syncingNow: boolean;
  previewingSync: boolean;
}

const DAILY_NEW_PRESETS: Array<{ value: number; label: string }> = [
  { value: 10, label: '10' },
  { value: 15, label: '15' },
  { value: 20, label: '20' },
  { value: 25, label: '25' },
  { value: 0, label: 'Không giới hạn' },
];

function renderProgressText(progress: TodayLangProgressDTO): {
  text: string;
  pct: number;
} {
  if (progress.dailyNewLimit === 0) {
    return {
      text: `Hôm nay đã học ${progress.learnedNewToday} câu mới (Không giới hạn)`,
      pct: 100,
    };
  }
  const pct = Math.min(
    100,
    Math.round((progress.learnedNewToday / Math.max(1, progress.dailyNewLimit)) * 100)
  );
  return {
    text: `Hôm nay đã học ${progress.learnedNewToday} / ${progress.dailyNewLimit} câu mới`,
    pct,
  };
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  todayProgress,
  onSettingsUpdated,
  onDataChanged,
  onManualSyncNow,
  onPreviewSyncNow,
  syncingNow,
  previewingSync,
}) => {
  const [displayName, setDisplayName] = useState('Bạn');
  const [deviceName, setDeviceName] = useState('Desktop');
  const [defaultLang, setDefaultLang] = useState<Language>('en');
  const [studyGoalNote, setStudyGoalNote] = useState('');

  const [dailyNewLimitEn, setDailyNewLimitEn] = useState(15);
  const [dailyNewLimitFr, setDailyNewLimitFr] = useState(15);
  const [dailyReviewLimitEn, setDailyReviewLimitEn] = useState(0);
  const [dailyReviewLimitFr, setDailyReviewLimitFr] = useState(0);
  const [dayResetHour, setDayResetHour] = useState(4);

  const [requireDueBeforeNew, setRequireDueBeforeNew] = useState(true);
  const [requeueMode, setRequeueMode] = useState<RequeueMode>('end_of_session');
  const [ttsRate, setLocalTtsRate] = useState(1.0);

  const [syncProvider, setSyncProvider] = useState<SyncProvider>('none');
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [googleConnecting, setGoogleConnecting] = useState(false);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [googleConnectedEmail, setGoogleConnectedEmail] = useState<string | null>(
    null
  );
  const [downloadingCloud, setDownloadingCloud] = useState(false);
  const [syncFolderPath, setSyncFolderPath] = useState('');
  const [autoSyncEnabled, setAutoSyncEnabled] = useState(false);
  const [autoSyncIntervalMinutes, setAutoSyncIntervalMinutes] = useState(30);

  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [backupMessage, setBackupMessage] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!settings) return;
    setDisplayName(settings.displayName);
    setDeviceName(settings.deviceName);
    setDefaultLang(settings.defaultLang);
    setStudyGoalNote(settings.studyGoalNote ?? '');
    setDailyNewLimitEn(settings.dailyNewLimitEn);
    setDailyNewLimitFr(settings.dailyNewLimitFr);
    setDailyReviewLimitEn(settings.dailyReviewLimitEn);
    setDailyReviewLimitFr(settings.dailyReviewLimitFr);
    setDayResetHour(settings.dayResetHour);
    setRequireDueBeforeNew(settings.requireDueBeforeNew);
    setRequeueMode(settings.requeueMode);
    setLocalTtsRate(settings.ttsRate);
    setSyncProvider(settings.syncProvider ?? (settings.syncFolderPath ? 'local_folder' : 'none'));
    setGoogleConnectedEmail(settings.googleAccountEmail ?? null);
    if (settings.googleAccountEmail) {
      setGoogleConnected(true);
    }
    setSyncFolderPath(settings.syncFolderPath ?? '');
    setAutoSyncEnabled(settings.autoSyncEnabled);
    setAutoSyncIntervalMinutes(settings.autoSyncIntervalMinutes);
  }, [settings]);

  useEffect(() => {
    const syncGoogleStatus = () => {
      api
        .getGoogleAuthStatus()
        .then((res) => {
          setGoogleConnected(Boolean(res.connected));
          setGoogleConnectedEmail(res.email ?? null);
          if (res.connected) {
            setSyncProvider('google_drive_appdata');
          }
        })
        .catch(() => {});
    };

    syncGoogleStatus();

    const handleReturn = () => {
      if (document.visibilityState === 'visible') {
        syncGoogleStatus();
      }
    };
    const handleNativeOAuthUpdated = () => syncGoogleStatus();

    document.addEventListener('visibilitychange', handleReturn);
    window.addEventListener('focus', syncGoogleStatus);
    window.addEventListener('android-oauth-updated', handleNativeOAuthUpdated);
    return () => {
      document.removeEventListener('visibilitychange', handleReturn);
      window.removeEventListener('focus', syncGoogleStatus);
      window.removeEventListener('android-oauth-updated', handleNativeOAuthUpdated);
    };
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.updateSettings({
        displayName: displayName.trim() || 'Bạn',
        deviceName: deviceName.trim() || 'Desktop',
        defaultLang,
        studyGoalNote: studyGoalNote.trim() || null,
        dailyNewLimitEn: Math.max(0, Math.floor(Number(dailyNewLimitEn) || 0)),
        dailyNewLimitFr: Math.max(0, Math.floor(Number(dailyNewLimitFr) || 0)),
        dailyReviewLimitEn: Math.max(0, Math.floor(Number(dailyReviewLimitEn) || 0)),
        dailyReviewLimitFr: Math.max(0, Math.floor(Number(dailyReviewLimitFr) || 0)),
        dayResetHour: Math.min(23, Math.max(0, Math.floor(Number(dayResetHour) || 0))),
        requireDueBeforeNew,
        requeueMode,
        ttsRate: Math.min(1.5, Math.max(0.5, Number(ttsRate) || 1.0)),
        syncProvider,
        syncFolderPath: syncFolderPath.trim() || null,
        autoSyncEnabled,
        autoSyncIntervalMinutes: Math.min(
          180,
          Math.max(5, Math.floor(Number(autoSyncIntervalMinutes) || 30))
        ),
      });
      setTtsRate(res.settings.ttsRate);
      onSettingsUpdated(res.settings, res.todayProgress);
      toast.success('Đã lưu cài đặt cá nhân hóa!');
    } catch {
      // toast handled by api helper
    } finally {
      setSaving(false);
    }
  };

  const saveOrShareBlob = async (filename: string, blob: Blob) => {
    if (isNativeAndroid()) {
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const { Share } = await import('@capacitor/share');
      const buf = new Uint8Array(await blob.arrayBuffer());
      const written = await Filesystem.writeFile({
        path: filename,
        data: uint8ToBase64(buf),
        directory: Directory.Cache,
      });
      await Share.share({
        title: filename,
        text: 'Bản sao lưu dữ liệu AppHocNgoaiNgu',
        url: written.uri,
        dialogTitle: 'Chia sẻ / Lưu file sao lưu .json',
      });
      return;
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    setExporting(true);
    setBackupMessage(null);
    try {
      const { filename, blob } = await api.exportBackup();
      await saveOrShareBlob(filename, blob);
      setBackupMessage({
        kind: 'success',
        text: `Đã xuất file sao lưu thành công: ${filename}`,
      });
      toast.success('Đã xuất file Backup .json!');
    } catch (err) {
      setBackupMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Không thể xuất file Backup.',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadCloudBackup = async () => {
    setDownloadingCloud(true);
    setBackupMessage(null);
    try {
      const { filename, blob } = await api.downloadCloudBackup();
      await saveOrShareBlob(filename, blob);
      setBackupMessage({
        kind: 'success',
        text: `Đã tải bản sao từ Cloud: ${filename}`,
      });
      toast.success('Đã tải bản sao dữ liệu từ Cloud!');
    } catch (err) {
      setBackupMessage({
        kind: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Không thể tải bản sao từ Cloud.',
      });
    } finally {
      setDownloadingCloud(false);
    }
  };

  const handleConnectGoogle = async () => {
    if (!googleClientId.trim()) {
      toast.warning('Vui lòng nhập Google OAuth Desktop Client ID.');
      return;
    }
    setGoogleConnecting(true);
    try {
      const res = await api.connectGoogleDesktop({
        clientId: googleClientId.trim(),
        clientSecret: googleClientSecret.trim() || undefined,
      });
      setGoogleConnected(true);
      setGoogleConnectedEmail(res.email ?? null);
      setSyncProvider('google_drive_appdata');
      onSettingsUpdated(res.settings, res.todayProgress);
      toast.success('Đã kết nối Google Drive AppData!', {
        description: res.email ? `Tài khoản: ${res.email}` : 'Sẵn sàng đồng bộ.',
      });
    } catch (err) {
      toast.error('Kết nối Google thất bại', {
        description:
          err instanceof Error
            ? err.message
            : 'Vui lòng kiểm tra Client ID & Client Secret.',
        hint: 'Với loại Desktop app, hãy dán đủ cả Client ID (.apps.googleusercontent.com) và Client Secret (GOCSPX-...).',
      });
    } finally {
      setGoogleConnecting(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    try {
      const res = await api.disconnectGoogle();
      setGoogleConnected(false);
      setGoogleConnectedEmail(null);
      setSyncProvider(res.settings.syncProvider);
      onSettingsUpdated(res.settings, res.todayProgress);
      toast.success('Đã ngắt kết nối tài khoản Google.');
    } catch {
      // handled by api toast
    }
  };

  const handleImportFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (
      importMode === 'replace' &&
      !window.confirm(
        'Chế độ "Khôi phục toàn bộ (Replace)" sẽ thay thế toàn bộ câu học và lịch sử ôn tập trên máy bằng file Backup này. Bạn chắc chắn muốn tiếp tục?'
      )
    ) {
      return;
    }

    setImporting(true);
    setBackupMessage(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as SyncBackupPayload;
      const res = await api.importBackup(parsed, importMode);
      const r = res.mergeResult;
      onSettingsUpdated(res.settings, res.todayProgress);
      onDataChanged();
      setTtsRate(res.settings.ttsRate);
      setBackupMessage({
        kind: 'success',
        text: `Hoàn tất (${r.mode === 'replace' ? 'Khôi phục' : 'Gộp dữ liệu'}): +${r.sentencesInserted} câu mới, ${r.sentencesUpdated} cập nhật, +${r.reviewLogsInserted} lượt ôn, ${r.srsReplayedCount} câu replay SRS.`,
      });
      toast.success('Nhập gói Backup hoàn tất!');
    } catch (err) {
      setBackupMessage({
        kind: 'error',
        text:
          err instanceof Error ? err.message : 'File Backup không hợp lệ.',
      });
    } finally {
      setImporting(false);
    }
  };

  const enProg = todayProgress?.en
    ? renderProgressText(todayProgress.en)
    : null;
  const frProg = todayProgress?.fr
    ? renderProgressText(todayProgress.fr)
    : null;

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Cài đặt & Đồng bộ Local-First
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Tùy chỉnh hạn mức học hàng ngày, tốc độ phát âm và sao lưu/đồng bộ an toàn qua thư mục riêng (Private).
          </p>
        </div>

        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-semibold shadow-xs transition cursor-pointer"
        >
          <Save className="w-4 h-4" />
          {saving ? 'Đang lưu...' : 'Lưu cài đặt'}
        </button>
      </div>

      <form onSubmit={handleSave} className="space-y-5">
        {/* Khối 1: Hồ sơ trên máy */}
        <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-slate-900 font-bold text-base">
            <User className="w-5 h-5 text-indigo-600" />
            <span>1. Hồ sơ trên máy</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">
                Tên hiển thị
              </span>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                placeholder="VD: Minh"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">
                Tên thiết bị (chỉ dùng phân biệt khi đồng bộ)
              </span>
              <input
                type="text"
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                placeholder="VD: Laptop-Windows"
              />
            </label>

            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-slate-700 block">
                Ngôn ngữ mặc định khi mở app
              </span>
              <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200">
                {(['en', 'fr'] as Language[]).map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setDefaultLang(l)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                      defaultLang === l
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {l === 'en' ? '🇬🇧 Tiếng Anh (EN)' : '🇫🇷 Tiếng Pháp (FR)'}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">
                Ghi chú mục tiêu học tập
              </span>
              <input
                type="text"
                value={studyGoalNote}
                onChange={(e) => setStudyGoalNote(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500 text-sm"
                placeholder="VD: 15 câu mỗi ngày, giữ chuỗi 30 ngày"
              />
            </label>
          </div>
        </section>

        {/* Khối 2: Giới hạn học hàng ngày */}
        <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex items-center gap-2 text-slate-900 font-bold text-base">
            <Sliders className="w-5 h-5 text-indigo-600" />
            <span>2. Giới hạn học hàng ngày (tách riêng EN / FR)</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Tiếng Anh */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="font-bold text-sm text-slate-900">
                🇬🇧 Tiếng Anh (EN)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DAILY_NEW_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setDailyNewLimitEn(preset.value)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                      dailyNewLimitEn === preset.value
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {enProg && (
                <div className="space-y-1">
                  <div className="text-xs text-slate-600 font-medium">
                    {enProg.text}
                  </div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 transition-all"
                      style={{ width: `${enProg.pct}%` }}
                    />
                  </div>
                </div>
              )}
              <label className="flex items-center justify-between gap-2 text-xs text-slate-600 pt-1">
                <span>Giới hạn ôn tập/ngày (0 = Không giới hạn)</span>
                <input
                  type="number"
                  min={0}
                  value={dailyReviewLimitEn}
                  onChange={(e) => setDailyReviewLimitEn(Number(e.target.value))}
                  className="w-20 px-2 py-1 rounded-lg border border-slate-300 bg-white text-right text-xs"
                />
              </label>
            </div>

            {/* Tiếng Pháp */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="font-bold text-sm text-slate-900">
                🇫🇷 Tiếng Pháp (FR)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DAILY_NEW_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setDailyNewLimitFr(preset.value)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                      dailyNewLimitFr === preset.value
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {frProg && (
                <div className="space-y-1">
                  <div className="text-xs text-slate-600 font-medium">
                    {frProg.text}
                  </div>
                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 transition-all"
                      style={{ width: `${frProg.pct}%` }}
                    />
                  </div>
                </div>
              )}
              <label className="flex items-center justify-between gap-2 text-xs text-slate-600 pt-1">
                <span>Giới hạn ôn tập/ngày (0 = Không giới hạn)</span>
                <input
                  type="number"
                  min={0}
                  value={dailyReviewLimitFr}
                  onChange={(e) => setDailyReviewLimitFr(Number(e.target.value))}
                  className="w-20 px-2 py-1 rounded-lg border border-slate-300 bg-white text-right text-xs"
                />
              </label>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
              <span>Giờ reset ngày học mới (0–23h, mặc định 4h sáng):</span>
              <input
                type="number"
                min={0}
                max={23}
                value={dayResetHour}
                onChange={(e) => setDayResetHour(Number(e.target.value))}
                className="w-20 px-2.5 py-1.5 rounded-xl border border-slate-300 text-sm text-center"
              />
            </label>
          </div>
        </section>

        {/* Khối 3: Cách học & Phát âm */}
        <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-slate-900 font-bold text-base">
            <Volume2 className="w-5 h-5 text-indigo-600" />
            <span>3. Cách học & Phát âm</span>
          </div>

          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={requireDueBeforeNew}
              onChange={(e) => setRequireDueBeforeNew(e.target.checked)}
              className="w-4 h-4 accent-indigo-600 rounded"
            />
            <span className="text-sm text-slate-800">
              Ưu tiên ôn câu đến hạn trước khi mở câu mới
            </span>
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-slate-700 block">
              Chế độ xếp lại câu/cặp chưa thuộc (chấm mức 1)
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setRequeueMode('end_of_session')}
                className={`p-3 rounded-2xl border text-left transition cursor-pointer ${
                  requeueMode === 'end_of_session'
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-bold">Cuối buổi học</div>
                <div className="text-[11px] opacity-80 mt-0.5">
                  Đẩy xuống cuối hàng đợi hiện tại (mặc định).
                </div>
              </button>
              <button
                type="button"
                onClick={() => setRequeueMode('before_new_cards')}
                className={`p-3 rounded-2xl border text-left transition cursor-pointer ${
                  requeueMode === 'before_new_cards'
                    ? 'border-indigo-500 bg-indigo-50 text-indigo-950'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="text-xs font-bold">Trước các câu mới</div>
                <div className="text-[11px] opacity-80 mt-0.5">
                  Chèn ngay trước câu mới đầu tiên còn lại.
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700">
                Tốc độ đọc TTS: <strong>{ttsRate.toFixed(2)}x</strong>
              </span>
              <button
                type="button"
                onClick={() =>
                  speakFullSentence(
                    defaultLang === 'fr'
                      ? "Bonjour, j'apprends le français chaque jour."
                      : 'Hello, I practice English sentences every day.',
                    defaultLang,
                    ttsRate
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 text-xs font-semibold cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                Nghe thử
              </button>
            </div>
            <input
              type="range"
              min={0.5}
              max={1.5}
              step={0.05}
              value={ttsRate}
              onChange={(e) => setLocalTtsRate(Number(e.target.value))}
              className="w-full accent-indigo-600 cursor-pointer"
            />
            <div className="flex justify-between text-[10px] text-slate-400">
              <span>0.5x (Chậm)</span>
              <span>1.0x (Chuẩn)</span>
              <span>1.5x (Nhanh)</span>
            </div>
          </div>
        </section>

        {/* Khối 4: Sao lưu & Đồng bộ Local-first */}
        <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-5">
          <div className="flex items-center gap-2 text-slate-900 font-bold text-base">
            <Cloud className="w-5 h-5 text-indigo-600" />
            <span>4. Sao lưu & Đồng bộ (Local-first)</span>
          </div>

          {/* Export / Import */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="text-xs font-bold text-slate-800">
              Sao lưu thủ công (.json)
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleExport}
                disabled={exporting}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {exporting ? 'Đang xuất...' : 'Xuất Backup .json'}
              </button>

              <div className="inline-flex items-center gap-2 text-xs text-slate-700 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5">
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="importMode"
                    checked={importMode === 'merge'}
                    onChange={() => setImportMode('merge')}
                    className="accent-indigo-600"
                  />
                  Gộp dữ liệu (Merge)
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer">
                  <input
                    type="radio"
                    name="importMode"
                    checked={importMode === 'replace'}
                    onChange={() => setImportMode('replace')}
                    className="accent-rose-600"
                  />
                  Khôi phục toàn bộ (Replace)
                </label>
              </div>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={importing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-300 text-indigo-800 text-xs font-semibold transition cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {importing ? 'Đang nhập...' : 'Nhập Backup .json'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportFileChange}
                className="hidden"
              />
            </div>

            {backupMessage && (
              <div
                className={`p-3 rounded-xl text-xs flex items-start gap-2 ${
                  backupMessage.kind === 'success'
                    ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border border-rose-200 text-rose-900'
                }`}
              >
                {backupMessage.kind === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                )}
                <span>{backupMessage.text}</span>
              </div>
            )}
          </div>

          {/* Chọn nguồn đồng bộ */}
          <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
              <FolderSync className="w-4 h-4 text-indigo-600" />
              <span>Nguồn đồng bộ đa thiết bị (Windows PC ↔ Galaxy A56)</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  {
                    value: 'google_drive_appdata',
                    title: 'Google Drive AppData',
                    desc: 'Đồng bộ chung PC & Android (nén Gzip)',
                  },
                  {
                    value: 'local_folder',
                    title: 'Thư mục máy (Local)',
                    desc: 'Google Drive Desktop (chỉ PC)',
                  },
                  {
                    value: 'none',
                    title: 'Tắt đồng bộ',
                    desc: 'Chỉ lưu cục bộ & Backup tay',
                  },
                ] as Array<{ value: SyncProvider; title: string; desc: string }>
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSyncProvider(opt.value)}
                  className={`p-3 rounded-2xl border text-left transition cursor-pointer ${
                    syncProvider === opt.value
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-950'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.title}</div>
                  <div className="text-[11px] opacity-80 mt-0.5">{opt.desc}</div>
                </button>
              ))}
            </div>

            {syncProvider === 'google_drive_appdata' && (
              <div className="p-3.5 rounded-2xl bg-white border border-indigo-200/80 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs text-slate-700">
                    Trạng thái Google:{' '}
                    {googleConnected ? (
                      <strong className="text-emerald-700">
                        {googleConnectedEmail
                          ? `Đã kết nối (${googleConnectedEmail})`
                          : 'Đã kết nối Google Drive'}
                      </strong>
                    ) : (
                      <strong className="text-amber-700">Chưa đăng nhập</strong>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {googleConnected && (
                      <button
                        type="button"
                        onClick={handleDisconnectGoogle}
                        className="px-3 py-1.5 rounded-xl border border-rose-300 text-rose-700 hover:bg-rose-50 text-xs font-semibold cursor-pointer"
                      >
                        Ngắt kết nối
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleDownloadCloudBackup}
                      disabled={downloadingCloud || !googleConnected}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {downloadingCloud
                        ? 'Đang tải...'
                        : 'Tải bản sao Cloud (.json)'}
                    </button>
                  </div>
                </div>

                {!googleConnected && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                    <input
                      type="text"
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                      placeholder="Desktop OAuth Client ID (*.apps.googleusercontent.com)"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono"
                    />
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="password"
                        value={googleClientSecret}
                        onChange={(e) => setGoogleClientSecret(e.target.value)}
                        placeholder="Client Secret (GOCSPX-... · bắt buộc)"
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={handleConnectGoogle}
                        disabled={googleConnecting}
                        className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                      >
                        {googleConnecting ? 'Đang mở...' : 'Kết nối Google'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="text-[11px] text-slate-500">
                  {isNativeAndroid() ? (
                    <>
                      Bảo mật: Dùng chung <strong>Desktop OAuth Client ID</strong> với PC.
                      Token chỉ lưu trong vùng riêng tư của App Android — không bao giờ ghi vào SQLite hay file Backup.
                    </>
                  ) : (
                    <>
                      Bảo mật: OAuth token trên Windows được lưu tách biệt tại{' '}
                      <code className="px-1 bg-slate-100 rounded">
                        %LOCALAPPDATA%\AppHocNgoaiNgu\google-oauth.json
                      </code>{' '}
                      (ngoài OneDrive &amp; ngoài Git). Không bao giờ ghi token vào SQLite.
                    </>
                  )}
                </div>
              </div>
            )}

            {syncProvider === 'local_folder' && (
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-600">
                  Đường dẫn thư mục Sync (chế độ Private, tuyệt đối không share link công khai)
                </span>
                <input
                  type="text"
                  value={syncFolderPath}
                  onChange={(e) => setSyncFolderPath(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-mono"
                  placeholder="VD: G:\My Drive\AppHocNgoaiNguSync"
                />
              </label>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoSyncEnabled}
                    onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600 rounded"
                  />
                  Tự động đồng bộ ngầm
                </label>

                <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                  <span>Chu kỳ (phút):</span>
                  <input
                    type="number"
                    min={5}
                    max={180}
                    value={autoSyncIntervalMinutes}
                    onChange={(e) =>
                      setAutoSyncIntervalMinutes(Number(e.target.value))
                    }
                    className="w-16 px-2 py-1 rounded-lg border border-slate-300 bg-white text-center text-xs"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onPreviewSyncNow}
                  disabled={
                    previewingSync ||
                    syncingNow ||
                    syncProvider === 'none' ||
                    (syncProvider === 'local_folder' && !syncFolderPath.trim()) ||
                    (syncProvider === 'google_drive_appdata' && !googleConnected)
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-800 text-xs font-semibold transition cursor-pointer"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  {previewingSync ? 'Đang kiểm tra...' : 'Kiểm tra thay đổi'}
                </button>

                <button
                  type="button"
                  onClick={onManualSyncNow}
                  disabled={
                    syncingNow ||
                    previewingSync ||
                    syncProvider === 'none' ||
                    (syncProvider === 'local_folder' && !syncFolderPath.trim()) ||
                    (syncProvider === 'google_drive_appdata' && !googleConnected)
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold transition cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${syncingNow ? 'animate-spin' : ''}`}
                  />
                  {syncingNow ? 'Đang đồng bộ...' : 'Đồng bộ ngay'}
                </button>
              </div>
            </div>

            {settings && (
              <div className="text-[11px] text-slate-500 pt-1 flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  Revision đã đồng bộ: <strong>{settings.lastSyncedRevision}</strong>
                </span>
                <span>
                  Lần cuối:{' '}
                  <strong>
                    {settings.lastSyncedAt
                      ? new Date(settings.lastSyncedAt).toLocaleString('vi-VN')
                      : 'Chưa từng đồng bộ'}
                  </strong>
                </span>
                <span>
                  Trạng thái:{' '}
                  <strong
                    className={
                      settings.hasPendingChanges
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                    }
                  >
                    {settings.hasPendingChanges
                      ? 'Có thay đổi chưa đẩy lên'
                      : 'Đã khớp'}
                  </strong>
                </span>
              </div>
            )}
          </div>
        </section>
      </form>
    </div>
  );
};
