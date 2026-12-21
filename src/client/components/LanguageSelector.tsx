import React from 'react';
import { BookOpen, FileSpreadsheet, HelpCircle, Layers, Play, RefreshCw } from 'lucide-react';
import type {
  Language,
  LanguageStatsDTO,
  TodayProgressDTO,
} from '../../shared/types';

interface LanguageSelectorProps {
  stats: LanguageStatsDTO | null;
  todayProgress?: TodayProgressDTO | null;
  loading: boolean;
  syncingMaster: boolean;
  lastSyncMessage: string | null;
  onSelectStudy: (lang: Language) => void;
  onSelectManager: (lang: Language, filterUnanswered?: boolean) => void;
  onOpenImport: (lang: Language) => void;
  onQuickSyncMaster: () => void;
}

export const LanguageSelector: React.FC<LanguageSelectorProps> = ({
  stats,
  todayProgress,
  loading,
  syncingMaster,
  lastSyncMessage,
  onSelectStudy,
  onSelectManager,
  onOpenImport,
  onQuickSyncMaster,
}) => {
  const cards: Array<{
    lang: Language;
    flag: string;
    title: string;
    subtitle: string;
    accentBorder: string;
    accentBtn: string;
    accentBadge: string;
  }> = [
    {
      lang: 'en',
      flag: '🇬🇧',
      title: 'Tiếng Anh (English)',
      subtitle: 'Luyện phản xạ câu & cụm từ giao tiếp, phrasal verbs, idioms',
      accentBorder: 'border-indigo-200 hover:border-indigo-400',
      accentBtn: 'bg-indigo-600 hover:bg-indigo-700 text-white',
      accentBadge: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    },
    {
      lang: 'fr',
      flag: '🇫🇷',
      title: 'Tiếng Pháp (Français)',
      subtitle: 'Hỗ trợ gõ không dấu (l\'école → lecole, Qu\'est-ce → questce, œ → oe)',
      accentBorder: 'border-sky-200 hover:border-sky-400',
      accentBtn: 'bg-sky-600 hover:bg-sky-700 text-white',
      accentBadge: 'bg-sky-50 text-sky-700 border-sky-200',
    },
  ];

  return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-8">
        <div className="flex items-center gap-3.5">
          <img
            src="/iconApp.png"
            alt="App Icon"
            className="w-12 h-12 rounded-xl shadow-sm border border-slate-200 object-cover shrink-0 bg-white"
          />
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
              Ôn Tập Câu & Cụm Từ Ngoại Ngữ
            </h1>
            <p className="text-slate-600 text-sm mt-1">
              Chọn riêng không gian ngôn ngữ để bắt đầu phiên học tập trung (SRS & Cặp Hỏi–Đáp).
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onQuickSyncMaster}
          disabled={syncingMaster}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:border-emerald-500 hover:bg-emerald-50/50 text-slate-800 text-sm font-semibold shadow-2xs transition cursor-pointer disabled:opacity-60"
          title="Đồng bộ Upsert kiểu Anki trực tiếp từ imports/master-data.csv"
        >
          <RefreshCw className={`w-4 h-4 text-emerald-600 ${syncingMaster ? 'animate-spin' : ''}`} />
          {syncingMaster ? 'Đang đồng bộ...' : 'Đồng bộ File Master'}
        </button>
      </div>

      {lastSyncMessage && (
        <div className="mb-6 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-sm font-medium flex items-center justify-between">
          <span>{lastSyncMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {cards.map((item) => {
          const langStats = stats?.[item.lang] ?? {
            dueCount: 0,
            newCount: 0,
            totalCount: 0,
            unansweredQuestionCount: 0,
          };
          const langProgress = todayProgress?.[item.lang] ?? null;
          const allowedNewToday = langProgress
            ? langProgress.remainingNew === null
              ? langStats.newCount
              : Math.min(langStats.newCount, langProgress.remainingNew)
            : langStats.newCount;
          const readyToStudy = langStats.dueCount + allowedNewToday;

          return (
            <div
              key={item.lang}
              className={`bg-white rounded-2xl border-2 ${item.accentBorder} p-6 shadow-xs transition flex flex-col justify-between`}
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="text-3xl" role="img" aria-label={item.title}>
                      {item.flag}
                    </span>
                    <div>
                      <h2 className="text-xl font-bold text-slate-900">
                        {item.title}
                      </h2>
                    </div>
                  </div>
                  <span
                    className={`text-xs font-semibold px-2.5 py-1 rounded-full border ${item.accentBadge}`}
                  >
                    {loading ? '...' : `${langStats.totalCount} thẻ`}
                  </span>
                </div>

                <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                  {item.subtitle}
                </p>

                <div className="grid grid-cols-3 gap-2.5 mt-5">
                  <div className="rounded-xl bg-rose-50/80 border border-rose-200/80 p-3 text-center">
                    <div className="text-xl font-bold text-rose-700">
                      {loading ? '-' : langStats.dueCount}
                    </div>
                    <div className="text-[11px] font-medium text-rose-800 mt-0.5">
                      Đến hạn ôn
                    </div>
                  </div>

                  <div className="rounded-xl bg-amber-50/80 border border-amber-200/80 p-3 text-center">
                    <div className="text-xl font-bold text-amber-700">
                      {loading ? '-' : allowedNewToday}
                    </div>
                    <div className="text-[11px] font-medium text-amber-800 mt-0.5">
                      {langProgress && langProgress.dailyNewLimit > 0
                        ? `Mới hôm nay`
                        : 'Câu mới'}
                    </div>
                    {!loading && langProgress && langProgress.dailyNewLimit > 0 && (
                      <div className="text-[10px] text-amber-700/80 mt-0.5">
                        Kho: {langStats.newCount}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => onSelectManager(item.lang, true)}
                    className="rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 p-3 text-center transition cursor-pointer"
                    title="Xem danh sách câu hỏi chưa có câu trả lời để bổ sung"
                  >
                    <div className="text-xl font-bold text-slate-700">
                      {loading ? '-' : langStats.unansweredQuestionCount}
                    </div>
                    <div className="text-[11px] font-medium text-slate-600 mt-0.5 flex items-center justify-center gap-1">
                      <HelpCircle className="w-3 h-3" />
                      Thiếu đáp án
                    </div>
                  </button>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-slate-100 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => onSelectStudy(item.lang)}
                  className={`w-full py-3 px-4 rounded-xl font-semibold text-sm flex items-center justify-center gap-2 shadow-xs transition cursor-pointer ${item.accentBtn}`}
                >
                  <Play className="w-4 h-4 fill-current" />
                  {readyToStudy > 0
                    ? `Vào ôn tập ngay (${readyToStudy} thẻ)`
                    : 'Vào không gian ôn tập'}
                </button>

                {!loading && langProgress && langProgress.dailyNewLimit > 0 && (
                  <div className="text-[11px] text-slate-500 text-center">
                    Hạn mức hôm nay: đã học{' '}
                    <strong className="text-slate-700">
                      {langProgress.learnedNewToday}/{langProgress.dailyNewLimit}
                    </strong>{' '}
                    câu mới · tổng kho {langStats.newCount} câu mới
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectManager(item.lang, false)}
                    className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5" />
                    Quản lý Kho câu
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenImport(item.lang)}
                    className="py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Import / Đồng bộ
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-8 bg-white border border-slate-200 rounded-2xl p-4 text-xs text-slate-600 flex flex-wrap items-center gap-x-6 gap-y-2">
        <span className="font-semibold text-slate-800 flex items-center gap-1.5">
          <BookOpen className="w-4 h-4 text-indigo-600" />
          Phím tắt khi học:
        </span>
        <span>
          <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-300 rounded font-mono text-[11px]">
            Ctrl + Space
          </kbd>{' '}
          Mở gợi ý 👁 từ đang gõ
        </span>
        <span>
          <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-300 rounded font-mono text-[11px]">
            Alt + S
          </kbd>{' '}
          Nghe loa cả câu (ở khung xanh)
        </span>
        <span>
          <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-300 rounded font-mono text-[11px]">
            Enter
          </kbd>{' '}
          hoặc{' '}
          <kbd className="px-1.5 py-0.5 bg-slate-100 border border-slate-300 rounded font-mono text-[11px]">
            1..4
          </kbd>{' '}
          Qua thẻ tiếp theo
        </span>
      </div>
    </div>
  );
};
