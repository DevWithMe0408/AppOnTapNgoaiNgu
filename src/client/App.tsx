import React, { useCallback, useEffect, useState } from 'react';
import { BookOpenCheck, FileSpreadsheet, Home, Layers } from 'lucide-react';
import type {
  Language,
  LanguageStatsDTO,
  SentenceFilterMode,
} from '../shared/types';
import { api, startDesktopHeartbeat } from './lib/api';
import { toast } from './lib/toast';
import { ImportView } from './components/ImportView';
import { LanguageSelector } from './components/LanguageSelector';
import { SentenceManagerView } from './components/SentenceManagerView';
import { StudySession } from './components/StudySession';

export type ActiveTab = 'home' | 'study' | 'manager' | 'import';

export const App: React.FC = () => {
  const [activeLang, setActiveLang] = useState<Language>('en');
  const [activeTab, setActiveTab] = useState<ActiveTab>('home');
  const [managerInitialFilter, setManagerInitialFilter] =
    useState<SentenceFilterMode>('all');

  const [stats, setStats] = useState<LanguageStatsDTO | null>(null);
  const [loadingStats, setLoadingStats] = useState(true);
  const [syncingMaster, setSyncingMaster] = useState(false);
  const [lastSyncMessage, setLastSyncMessage] = useState<string | null>(null);

  const refreshStats = useCallback(async () => {
    try {
      const data = await api.getStats();
      setStats(data);
    } catch {
      // ignore initial offline race
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    refreshStats();
    const stopHeartbeat = startDesktopHeartbeat();
    return () => stopHeartbeat();
  }, [refreshStats]);

  const handleQuickSyncMaster = async () => {
    setSyncingMaster(true);
    setLastSyncMessage(null);
    try {
      const res = await api.syncMasterFile();
      const summary = `Đồng bộ File Master (${res.totalRows} dòng): +${res.insertedCount} thẻ mới | 🔄 ${res.updatedCount} cập nhật (giữ SRS) | ⏭️ ${res.skippedCount} không đổi.`;
      setLastSyncMessage(`✅ ${summary}`);

      if ((res.errorCount ?? 0) > 0) {
        toast.warning(
          `Đồng bộ xong nhưng có ${res.errorCount} dòng lỗi bị bỏ qua`,
          {
            description: (res.errorDetails ?? []).slice(0, 3).join('\n'),
            hint: 'Mở file imports/master-data.csv kiểm tra lại cú pháp các dòng báo lỗi trên.',
          }
        );
      } else {
        toast.success('Đồng bộ File Master hoàn tất!', {
          description: `+${res.insertedCount} thẻ mới · 🔄 ${res.updatedCount} cập nhật · ⏭️ ${res.skippedCount} bỏ qua`,
        });
      }
      await refreshStats();
    } catch (err) {
      setLastSyncMessage(
        `❌ Lỗi đồng bộ: ${err instanceof Error ? err.message : 'Không xác định'}`
      );
    } finally {
      setSyncingMaster(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Thanh điều hướng cố định trên cùng */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className="inline-flex items-center gap-2 font-bold text-slate-900 hover:text-indigo-600 transition cursor-pointer"
            >
              <BookOpenCheck className="w-5 h-5 text-indigo-600" />
              <span className="hidden sm:inline">AppHocNgoaiNgu</span>
            </button>

            {/* Nút chuyển nhanh ngôn ngữ EN / FR */}
            <div className="ml-2 inline-flex rounded-xl bg-slate-100 p-0.5 border border-slate-200">
              {(['en', 'fr'] as Language[]).map((l) => {
                const isSelected = activeLang === l;
                const due =
                  (stats?.[l]?.dueCount ?? 0) + (stats?.[l]?.newCount ?? 0);
                return (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setActiveLang(l)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                      isSelected
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span>{l === 'en' ? '🇬🇧 EN' : '🇫🇷 FR'}</span>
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

          <nav className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'home'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Home className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Trang chủ</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('study')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'study'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <BookOpenCheck className="w-3.5 h-3.5" />
              <span>Ôn tập</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setManagerInitialFilter('all');
                setActiveTab('manager');
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'manager'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Kho câu</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('import')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
                activeTab === 'import'
                  ? 'bg-indigo-50 text-indigo-700'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>Import</span>
            </button>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {activeTab === 'home' && (
          <LanguageSelector
            stats={stats}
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
            onImportCommitted={refreshStats}
          />
        )}
      </main>
    </div>
  );
};

export default App;
