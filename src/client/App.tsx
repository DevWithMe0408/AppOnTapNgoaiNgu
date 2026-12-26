import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  Cloud,
  CloudOff,
  FileSpreadsheet,
  Home,
  Layers,
  RefreshCw,
  Settings,
} from 'lucide-react';
import type {
  AppSettingsDTO,
  ImportPreviewResponseDTO,
  Language,
  LanguageStatsDTO,
  SentenceFilterMode,
  SyncConflictChoice,
  SyncPreviewDTO,
  TodayProgressDTO,
} from '../shared/types';
import { api, startDesktopHeartbeat } from './lib/api';
import { isNativeAndroid } from './lib/platform';
import { toast } from './lib/toast';
import { setTtsRate } from './lib/tts';
import { useIsMobile } from './lib/use-is-mobile';
import { ImportView } from './components/ImportView';
import { LanguageSelector } from './components/LanguageSelector';
import { SentenceManagerView } from './components/SentenceManagerView';
import { SettingsView } from './components/SettingsView';
import { StudySession } from './components/StudySession';
import { SyncConflictModal } from './components/SyncConflictModal';

export type ActiveTab = 'home' | 'study' | 'manager' | 'import' | 'settings';

type HeaderSyncBadge = 'synced' | 'syncing' | 'offline' | 'conflict';

export const App: React.FC = () => {
  const [activeLang, setActiveLang] = useState<Language>('en');
  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [managerInitialFilter, setManagerInitialFilter] =
    useState<SentenceFilterMode>('all');

  const [stats, setStats] = useState<LanguageStatsDTO | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [syncingMaster, setSyncingMaster] = useState(false);
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);

  const [settings, setSettings] = useState<AppSettingsDTO | null>(null);
  const [todayProgress, setTodayProgress] = useState<TodayProgressDTO | null>(
    null
  );
  const [syncBadge, setSyncBadge] = useState<HeaderSyncBadge>('synced');
  const [syncingNow, setSyncingNow] = useState(false);
  const [previewingSync, setPreviewingSync] = useState(false);
  const [resolvingSync, setResolvingSync] = useState(false);
  const [syncPreviewModal, setSyncPreviewModal] =
    useState<SyncPreviewDTO | null>(null);
  const [pendingSyncConflictPreview, setPendingSyncConflictPreview] =
    useState<SyncPreviewDTO | null>(null);
  const [pendingImportPreview, setPendingImportPreview] =
    useState<ImportPreviewResponseDTO | null>(null);
  const [cloudUpdateBanner, setCloudUpdateBanner] = useState(false);
  const [refreshQueueSignal, setRefreshQueueSignal] = useState(0);
  const [pullDistance, setPullDistance] = useState(0);
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const touchStartYRef = useRef<number | null>(null);
  const isMobile = useIsMobile();
  const [mobileHeaderHidden, setMobileHeaderHidden] = useState(false);

  const appliedInitialLangRef = useRef(false);
  const settingsRef = useRef<AppSettingsDTO | null>(null);
  settingsRef.current = settings;

  const refreshSettings = useCallback(async (applyDefaultLang = false) => {
    try {
      const res = await api.getSettings({ silentErrorToast: true });
      setSettings(res.settings);
      setTodayProgress(res.todayProgress);
      setTtsRate(res.settings.ttsRate);
      if (applyDefaultLang && !appliedInitialLangRef.current) {
        appliedInitialLangRef.current = true;
        setActiveLang(res.settings.defaultLang);
      }
      return res.settings;
    } catch {
      return null;
    }
  }, []);

  const refreshStats = useCallback(async () => {
    try {
      const [data] = await Promise.all([
        api.getStats(),
        refreshSettings(false),
      ]);
      setStats(data);
    } catch {
      // ignore initial offline race
    } finally {
      setLoadingStats(false);
    }
  }, [refreshSettings]);

  const handlePreviewSyncNow = useCallback(async () => {
    setPreviewingSync(true);
    try {
      const preview = await api.previewSync();
      setSyncPreviewModal(preview);
      if (preview.conflicts.length > 0) {
        setPendingSyncConflictPreview(preview);
        setSyncBadge('conflict');
      }
    } catch {
      // toast đã được api hiển thị
    } finally {
      setPreviewingSync(false);
    }
  }, []);

  const handleManualSyncNow = useCallback(async () => {
    setSyncingNow(true);
    setSyncBadge('syncing');
    try {
      const res = await api.pushSync();
      if (res.needsResolution && res.preview) {
        setPendingSyncConflictPreview(res.preview);
        setSyncPreviewModal(res.preview);
        setSyncBadge('conflict');
        toast.warning(
          `Phát hiện ${res.preview.conflicts.length} xung đột đồng bộ cần bạn chọn`,
          {
            description:
              'Vui lòng chọn giữ bản trên máy hoặc bản trên Cloud trước khi đẩy lên Drive.',
          }
        );
        return;
      }
      setSettings(res.settings);
      setPendingSyncConflictPreview(null);
      setSyncBadge('synced');
      setCloudUpdateBanner(false);
      await refreshStats();
      toast.success('Đồng bộ Cloud hoàn tất!', {
        description: res.pulledBeforePush
          ? `Đã gộp bản mới từ Cloud rồi đẩy revision #${res.remoteMeta?.revision ?? ''}`
          : `Đã đẩy bản mới (revision #${res.remoteMeta?.revision ?? ''})`,
      });
    } catch {
      setSyncBadge('offline');
    } finally {
      setSyncingNow(false);
    }
  }, [refreshStats]);

  const handleConfirmSyncResolve = useCallback(
    async (resolutions: Record<string, SyncConflictChoice>) => {
      if (!syncPreviewModal) return;
      setResolvingSync(true);
      setSyncBadge('syncing');
      try {
        const res = await api.resolveAndSync({
          expectedRevision: syncPreviewModal.remoteRevision,
          resolutions,
          pushAfterMerge: true,
        });
        setSettings(res.settings);
        setTodayProgress(res.todayProgress);
        setTtsRate(res.settings.ttsRate);
        setSyncPreviewModal(null);
        setPendingSyncConflictPreview(null);
        setSyncBadge('synced');
        setCloudUpdateBanner(false);
        setRefreshQueueSignal((v) => v + 1);
        await refreshStats();
        toast.success('Đã giải quyết xung đột & đồng bộ lên Cloud!', {
          description: res.remoteMeta
            ? `Bản mới nhất trên Cloud: revision #${res.remoteMeta.revision}`
            : undefined,
        });
      } catch {
        setSyncBadge(
          pendingSyncConflictPreview ? 'conflict' : 'offline'
        );
      } finally {
        setResolvingSync(false);
      }
    },
    [syncPreviewModal, pendingSyncConflictPreview, refreshStats]
  );

  useEffect(() => {
    refreshStats();
    refreshSettings(true);
    const stopHeartbeat = startDesktopHeartbeat();
    const handleFocusRecover = () => {
      if (document.visibilityState === 'visible' && !settingsRef.current) {
        refreshStats();
        refreshSettings(true);
      }
    };
    window.addEventListener('focus', handleFocusRecover);
    document.addEventListener('visibilitychange', handleFocusRecover);
    return () => {
      stopHeartbeat();
      window.removeEventListener('focus', handleFocusRecover);
      document.removeEventListener('visibilitychange', handleFocusRecover);
    };
  }, [refreshStats, refreshSettings]);

  // Đồng bộ ngầm (Background Sync) không chặn người dùng vào học ngay
  useEffect(() => {
    const isSyncConfigured =
      settings?.autoSyncEnabled &&
      (settings.syncProvider === 'google_drive_appdata' ||
        Boolean(settings.syncFolderPath));
    if (!isSyncConfigured) {
      return;
    }

    let cancelled = false;

    const checkAndPullInBackground = async () => {
      try {
        const status = await api.getSyncStatus({ silentErrorToast: true });
        if (cancelled) return;
        if (!status.configured) return;
        if (!status.reachable) {
          setSyncBadge('offline');
          return;
        }
        if (status.hasRemoteUpdate) {
          setSyncBadge('syncing');
          const pulled = await api.pullSync({ silentErrorToast: true });
          if (cancelled) return;
          if (pulled.needsResolution && pulled.preview) {
            setPendingSyncConflictPreview(pulled.preview);
            setSyncBadge('conflict');
            return;
          }
          if (pulled.pulled) {
            setSettings(pulled.settings);
            setTodayProgress(pulled.todayProgress);
            setTtsRate(pulled.settings.ttsRate);
            setPendingSyncConflictPreview(null);
            const nextStats = await api.getStats().catch(() => null);
            if (!cancelled && nextStats) setStats(nextStats);
            setCloudUpdateBanner(true);
          }
        }
        setSyncBadge('synced');
      } catch {
        if (!cancelled) setSyncBadge('offline');
      }
    };

    checkAndPullInBackground();

    const intervalMs = Math.max(5, settings.autoSyncIntervalMinutes) * 60_000;
    const timer = window.setInterval(async () => {
      const current = settingsRef.current;
      if (!current?.autoSyncEnabled || !current.hasPendingChanges) return;
      try {
        setSyncBadge('syncing');
        const pushed = await api.pushSync({ silentErrorToast: true });
        if (cancelled) return;
        if (pushed.needsResolution && pushed.preview) {
          setPendingSyncConflictPreview(pushed.preview);
          setSyncBadge('conflict');
          return;
        }
        setSettings(pushed.settings);
        setPendingSyncConflictPreview(null);
        setSyncBadge('synced');
      } catch {
        if (!cancelled) setSyncBadge('offline');
      }
    }, intervalMs);

    const pushOnLeave = () => {
      const current = settingsRef.current;
      if (!current?.autoSyncEnabled || !current.hasPendingChanges) {
        return;
      }
      if (isNativeAndroid()) {
        api.pushSync({ silentErrorToast: true }).catch(() => undefined);
        return;
      }
      try {
        fetch('/api/sync/push', {
          method: 'POST',
          keepalive: true,
        }).catch(() => {
          // ignore offline error on close
        });
      } catch {
        // ignore
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        pushOnLeave();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('beforeunload', pushOnLeave);

    let removeAppStateListener: (() => void) | null = null;
    if (isNativeAndroid()) {
      import('@capacitor/app')
        .then(async ({ App: CapApp }) => {
          const handle = await CapApp.addListener('appStateChange', ({ isActive }) => {
            if (isActive) {
              checkAndPullInBackground();
            } else {
              pushOnLeave();
            }
          });
          removeAppStateListener = () => {
            handle.remove().catch(() => undefined);
          };
        })
        .catch(() => undefined);
    }

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('beforeunload', pushOnLeave);
      removeAppStateListener?.();
    };
  }, [
    settings?.autoSyncEnabled,
    settings?.syncProvider,
    settings?.googleAccountEmail,
    settings?.syncFolderPath,
    settings?.autoSyncIntervalMinutes,
  ]);

  const handleQuickSyncMaster = async () => {
    setSyncingMaster(true);
    setLastSyncMessage(null);
    try {
      const pre = await api.previewImport({
        langDefault: activeLang,
        source: 'master_file',
      });

      if (pre.conflictCount > 0 || pre.errorCount > 0) {
        setPendingImportPreview(pre);
        setActiveTab('import');
        toast.warning(
          `File Master có ${pre.conflictCount} dòng trùng/khác biệt cần chọn`,
          {
            description:
              'Đã chuyển sang màn hình Import để bạn chọn giữ bản trên máy, lấy từ file hay giữ cả 2.',
          }
        );
        return;
      }

      const validRows = pre.rows.filter((r) => r.action !== 'ERROR');
      const res = await api.commitImport({
        rows: validRows,
        langDefault: activeLang,
      });
      const summary = `Đồng bộ File Master (${pre.rows.length} dòng): +${res.insertedCount} thẻ mới | ⏭️ ${res.skippedCount} không đổi.`;
      setLastSyncMessage(`✅ ${summary}`);
      toast.success('Đồng bộ File Master hoàn tất!', {
        description: `+${res.insertedCount} thẻ mới · ⏭️ ${res.skippedCount} bỏ qua`,
      });
      await refreshStats();
    } catch (err) {
      setLastSyncMessage(
        `❌ Lỗi đồng bộ: ${err instanceof Error ? err.message : 'Không xác định'}`
      );
    } finally {
      setSyncingMaster(false);
    }
  };

  const handlePullRefresh = useCallback(async () => {
    if (isPullRefreshing) return;
    setIsPullRefreshing(true);
    try {
      await Promise.all([refreshStats(), refreshSettings(false)]);
      const current = settingsRef.current;
      if (
        current?.syncProvider === 'google_drive_appdata' ||
        current?.syncFolderPath
      ) {
        const status = await api
          .getSyncStatus({ silentErrorToast: true })
          .catch(() => null);
        if (status?.reachable && status.hasRemoteUpdate) {
          const pulled = await api
            .pullSync({ silentErrorToast: true })
            .catch(() => null);
          if (pulled?.needsResolution && pulled.preview) {
            setPendingSyncConflictPreview(pulled.preview);
            setSyncBadge('conflict');
            toast.warning(
              `Có ${pulled.preview.conflicts.length} xung đột đồng bộ cần bạn chọn`,
              {
                description: 'Bấm vào nút cảnh báo xung đột trên thanh tiêu đề để xử lý.',
              }
            );
          } else if (pulled?.pulled) {
            setSettings(pulled.settings);
            setTodayProgress(pulled.todayProgress);
            setTtsRate(pulled.settings.ttsRate);
            setPendingSyncConflictPreview(null);
            const nextStats = await api.getStats().catch(() => null);
            if (nextStats) setStats(nextStats);
            setCloudUpdateBanner(true);
          }
        }
      }
      toast.success('Đã làm mới dữ liệu!');
    } finally {
      setIsPullRefreshing(false);
      setPullDistance(0);
    }
  }, [isPullRefreshing, refreshStats, refreshSettings]);

  // Reset thanh header về trạng thái hiện mỗi khi chuyển tab hoặc chuyển sang Desktop
  useEffect(() => {
    setMobileHeaderHidden(false);
  }, [activeTab, isMobile]);

  // Ẩn/hiện header khi cuộn trên Mobile (Kiểu 1 chuẩn Android) cho các màn hình cuộn theo window
  useEffect(() => {
    if (!isMobile || activeTab === 'study') return;

    let lastY = Math.max(0, window.scrollY);
    let accum = 0;
    const THRESHOLD = 16;

    const handleWindowScroll = () => {
      const y = Math.max(0, window.scrollY);
      if (y <= 12) {
        accum = 0;
        lastY = y;
        setMobileHeaderHidden(false);
        return;
      }

      const delta = y - lastY;
      lastY = y;
      if (delta === 0) return;

      if ((delta > 0 && accum < 0) || (delta < 0 && accum > 0)) {
        accum = 0;
      }
      accum += delta;

      if (accum > THRESHOLD) {
        setMobileHeaderHidden(true);
        accum = 0;
      } else if (accum < -THRESHOLD) {
        setMobileHeaderHidden(false);
        accum = 0;
      }
    };

    window.addEventListener('scroll', handleWindowScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleWindowScroll);
  }, [isMobile, activeTab]);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (activeTab === 'study') {
      touchStartYRef.current = null;
      return;
    }
    if (window.scrollY <= 0 && !isPullRefreshing && e.touches.length === 1) {
      touchStartYRef.current = e.touches[0].clientY;
    } else {
      touchStartYRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (activeTab === 'study' || touchStartYRef.current === null || isPullRefreshing) return;
    const dy = e.touches[0].clientY - touchStartYRef.current;
    if (dy > 0 && window.scrollY <= 0) {
      setPullDistance(Math.min(90, dy * 0.55));
    } else {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = () => {
    if (touchStartYRef.current === null) return;
    touchStartYRef.current = null;
    if (activeTab !== 'study' && pullDistance >= 58) {
      handlePullRefresh();
    } else {
      setPullDistance(0);
    }
  };

  const isMobileStudy = isMobile && activeTab === 'study';

  return (
    <div
      className={
        isMobileStudy
          ? 'h-[100dvh] flex flex-col overflow-hidden bg-slate-50'
          : isMobile
            ? 'min-h-screen flex flex-col bg-slate-50 pt-14'
            : 'min-h-screen flex flex-col bg-slate-50'
      }
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Thanh điều hướng: Desktop giữ cố định sticky top-0; Mobile tự ẩn khi cuộn xuống & hiện khi cuộn lên */}
      <header
        className={
          isMobile
            ? `bg-white border-b border-slate-200 fixed top-0 inset-x-0 z-30 transition-transform duration-200 ease-out will-change-transform ${
                mobileHeaderHidden ? '-translate-y-full' : 'translate-y-0'
              }`
            : 'bg-white border-b border-slate-200 sticky top-0 z-30'
        }
      >
        <div className="max-w-5xl mx-auto px-2.5 sm:px-4 h-14 flex items-center justify-between gap-1.5 sm:gap-3">
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className="inline-flex items-center gap-2 font-bold text-slate-900 hover:text-indigo-600 transition cursor-pointer shrink-0"
            >
              <BookOpenCheck className="w-5 h-5 text-indigo-600" />
              <span className="hidden sm:inline">AppHocNgoaiNgu</span>
            </button>

            {/* Nút chuyển nhanh ngôn ngữ EN / FR */}
            <div className="ml-1 sm:ml-2 inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200 shrink-0">
              {(['en', 'fr'] as Language[]).map((l) => {
                const isSelected = activeLang === l;
                const due =
                  (stats?.[l]?.dueCount ?? 0) + (stats?.[l]?.newCount ?? 0);
                return (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setActiveLang(l)}
                    className={`px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-semibold flex items-center gap-1 sm:gap-1.5 whitespace-nowrap transition cursor-pointer ${
                      isSelected
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span>
                      <span className="hidden sm:inline">{l === 'en' ? '🇬🇧 ' : '🇫🇷 '}</span>
                      {l === 'en' ? 'EN' : 'FR'}
                    </span>
                    {due > 0 && (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                          isSelected
                            ? 'bg-indigo-100 text-indigo-800'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {due}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <nav className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className={`px-2 sm:px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                activeTab === 'home'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
              aria-label="Trang chủ"
            >
              <Home className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden sm:inline">Trang chủ</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('study')}
              className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                activeTab === 'study'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <BookOpenCheck className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span>Ôn tập</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setManagerInitialFilter('all');
                setActiveTab('manager');
              }}
              className={`px-2.5 sm:px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                activeTab === 'manager'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
              aria-label="Kho câu"
            >
              <Layers className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden sm:inline">Kho câu</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('import')}
              className={`px-2 sm:px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                activeTab === 'import'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
              aria-label="Import"
            >
              <FileSpreadsheet className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden md:inline">Import</span>
            </button>

            <button
              type="button"
              onClick={() => {
                refreshSettings(false);
                setActiveTab('settings');
              }}
              className={`px-2 sm:px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                activeTab === 'settings'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
              title="Cài đặt & Đồng bộ"
              aria-label="Cài đặt"
            >
              <Settings className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
              <span className="hidden md:inline">Cài đặt</span>
            </button>

            {pendingSyncConflictPreview &&
            pendingSyncConflictPreview.conflicts.length > 0 ? (
              <button
                type="button"
                onClick={() => setSyncPreviewModal(pendingSyncConflictPreview)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border ml-1 bg-amber-100 border-amber-400 text-amber-950 hover:bg-amber-200 transition cursor-pointer"
                title="Bấm để chọn giữ bản trên máy hay bản trên Cloud"
              >
                <AlertTriangle className="w-3 h-3 text-amber-700" />
                <span>
                  {pendingSyncConflictPreview.conflicts.length} xung đột
                </span>
              </button>
            ) : (
              settings?.autoSyncEnabled && (
                <span
                  className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold border ml-1 ${
                    syncBadge === 'syncing'
                      ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                      : syncBadge === 'offline'
                        ? 'bg-amber-50 border-amber-200 text-amber-800'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  }`}
                  title="Trạng thái đồng bộ Cloud / Sync"
                >
                  {syncBadge === 'syncing' ? (
                    <>
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      <span>Đang đồng bộ...</span>
                    </>
                  ) : syncBadge === 'offline' ? (
                    <>
                      <CloudOff className="w-3 h-3" />
                      <span>Offline — dùng bản trên máy</span>
                    </>
                  ) : (
                    <>
                      <Cloud className="w-3 h-3" />
                      <span>Đã đồng bộ</span>
                    </>
                  )}
                </span>
              )
            )}
          </nav>
        </div>
      </header>

      {cloudUpdateBanner && (
        <div
          className={`bg-emerald-50 border-b border-emerald-200 px-4 py-2 shrink-0 ${
            isMobileStudy ? 'mt-14' : ''
          }`}
        >
          <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
            <span className="font-medium">
              Đã đồng bộ cập nhật mới từ Cloud. Thẻ đang học sẽ không bị ghi đè.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCloudUpdateBanner(false);
                  setRefreshQueueSignal((v) => v + 1);
                }}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
              >
                Làm mới hàng đợi
              </button>
              <button
                type="button"
                onClick={() => setCloudUpdateBanner(false)}
                className="text-emerald-700 hover:text-emerald-950 font-bold px-1 cursor-pointer"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      {(pullDistance > 12 || isPullRefreshing) && (
        <div
          className="flex items-center justify-center overflow-hidden transition-all duration-150 bg-indigo-50/80 border-b border-indigo-100 text-indigo-700 text-xs font-semibold"
          style={{ height: isPullRefreshing ? 40 : Math.min(44, pullDistance) }}
        >
          <RefreshCw
            className={`w-3.5 h-3.5 mr-1.5 ${isPullRefreshing ? 'animate-spin' : ''}`}
          />
          {isPullRefreshing
            ? 'Đang tải lại dữ liệu...'
            : pullDistance >= 58
              ? 'Thả ra để tải lại'
              : 'Kéo xuống để tải lại'}
        </div>
      )}

      <main
        className={
          isMobileStudy
            ? 'flex-1 min-h-0 flex flex-col overflow-hidden'
            : 'flex-1'
        }
      >
        {activeTab === 'home' && (
          <LanguageSelector
            stats={stats}
            todayProgress={todayProgress}
            loading={loadingStats}
            syncingMaster={syncingMaster}
            lastSyncMessage={lastSyncMessage}
            onSelectStudy={(lang) => {
              setActiveLang(lang);
              setActiveTab('study');
            }}
            onSelectManager={(lang, filterUnanswered) => {
              setActiveLang(lang);
              setManagerInitialFilter(
                filterUnanswered ? 'unanswered_questions' : 'all'
              );
              setActiveTab('manager');
            }}
            onOpenImport={(lang) => {
              setActiveLang(lang);
              setActiveTab('import');
            }}
            onQuickSyncMaster={handleQuickSyncMaster}
          />
        )}

        {activeTab === 'study' && (
          <StudySession
            key={activeLang}
            lang={activeLang}
            requeueMode={settings?.requeueMode ?? 'end_of_session'}
            refreshQueueSignal={refreshQueueSignal}
            isMobile={isMobile}
            mobileHeaderHidden={mobileHeaderHidden}
            onMobileHeaderHiddenChange={setMobileHeaderHidden}
            onExitToHome={() => {
              refreshStats();
              setActiveTab('home');
            }}
            onOpenManager={() => {
              setManagerInitialFilter('all');
              setActiveTab('manager');
            }}
            onStatsChanged={refreshStats}
          />
        )}

        {activeTab === 'manager' && (
          <SentenceManagerView
            lang={activeLang}
            initialFilter={managerInitialFilter}
            onDataChanged={refreshStats}
          />
        )}

        {activeTab === 'import' && (
          <ImportView
            defaultLang={activeLang}
            initialPreview={pendingImportPreview}
            onConsumeInitialPreview={() => setPendingImportPreview(null)}
            onImportCommitted={refreshStats}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            settings={settings}
            todayProgress={todayProgress}
            onSettingsUpdated={(nextSettings, nextProgress) => {
              setSettings(nextSettings);
              setTodayProgress(nextProgress);
            }}
            onDataChanged={refreshStats}
            onManualSyncNow={handleManualSyncNow}
            onPreviewSyncNow={handlePreviewSyncNow}
            syncingNow={syncingNow}
            previewingSync={previewingSync}
          />
        )}
      </main>

      {syncPreviewModal && (
        <SyncConflictModal
          preview={syncPreviewModal}
          resolving={resolvingSync}
          onClose={() => setSyncPreviewModal(null)}
          onRefreshPreview={handlePreviewSyncNow}
          onConfirmResolve={handleConfirmSyncResolve}
        />
      )}
    </div>
  );
};

export default App;
