import React, { useCallback, useEffect, useState } from 'react';
import {
  Edit3,
  HelpCircle,
  MessageCircle,
  Plus,
  PlusCircle,
  Search,
  Trash2,
  Volume2,
} from 'lucide-react';
import type {
  Language,
  PhraseHighlight,
  SentenceCardDTO,
  SentenceFilterMode,
} from '../../shared/types';
import { api } from '../lib/api';
import { getPhraseColorTheme } from '../lib/phrase-colors';
import { toast } from '../lib/toast';
import { speakFullSentence } from '../lib/tts';
import { QuickEditModal, type QuickModalMode } from './QuickEditModal';

interface SentenceManagerViewProps {
  lang: Language;
  initialFilter?: SentenceFilterMode;
  onDataChanged: () => void;
}

function renderInlineViHighlight(
  viText: string,
  phrases: PhraseHighlight[]
): React.ReactNode {
  if (!phrases || phrases.length === 0) return viText;
  const sorted = [...phrases]
    .filter(
      (p) =>
        p.viStartIdx >= 0 &&
        p.viEndIdx <= viText.length &&
        p.viStartIdx < p.viEndIdx
    )
    .sort((a, b) => a.viStartIdx - b.viStartIdx);

  const out: React.ReactNode[] = [];
  let cursor = 0;
  sorted.forEach((p, idx) => {
    if (p.viStartIdx < cursor) return;
    if (p.viStartIdx > cursor) {
      out.push(viText.slice(cursor, p.viStartIdx));
    }
    const theme = getPhraseColorTheme(p.colorSlot);
    out.push(
      <span key={idx} className={theme.viHighlight}>
        {viText.slice(p.viStartIdx, p.viEndIdx)}
      </span>
    );
    cursor = p.viEndIdx;
  });
  if (cursor < viText.length) {
    out.push(viText.slice(cursor));
  }
  return out;
}

function formatReviewSchedule(card: SentenceCardDTO): {
  text: string;
  badgeClass: string;
} {
  if (card.status === 'new') {
    return {
      text: 'Câu mới',
      badgeClass: 'bg-sky-50 text-sky-800 border-sky-200',
    };
  }
  const dueMs = new Date(card.nextReviewAt).getTime();
  if (dueMs <= Date.now()) {
    return {
      text: 'Đến hạn ôn',
      badgeClass: 'bg-rose-50 text-rose-800 border-rose-200',
    };
  }
  const d = new Date(card.nextReviewAt);
  const formatted = `${String(d.getDate()).padStart(2, '0')}/${String(
    d.getMonth() + 1
  ).padStart(2, '0')}/${d.getFullYear()}`;
  return {
    text: `Hẹn ${formatted}`,
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  };
}

export const SentenceManagerView: React.FC<SentenceManagerViewProps> = ({
  lang,
  initialFilter = 'all',
  onDataChanged,
}) => {
  const [filter, setFilter] = useState<SentenceFilterMode>(initialFilter);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<SentenceCardDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [modalMode, setModalMode] = useState<QuickModalMode | null>(null);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listSentences({
        lang,
        filter,
        q: search,
        limit: 300,
      });
      setItems(res.items);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  }, [lang, filter, search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetchList();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [fetchList]);

  const handleDelete = async (card: SentenceCardDTO) => {
    const msg =
      card.pairGroupId && card.sentenceRole === 'ANSWER'
        ? 'Xóa câu trả lời này? (Câu hỏi đi kèm sẽ được chuyển về trạng thái "Câu hỏi chưa có trả lời" và giữ nguyên điểm SRS).'
        : card.pairGroupId && card.sentenceRole === 'QUESTION'
          ? 'Xóa câu hỏi này khỏi kho câu?'
          : 'Bạn có chắc chắn muốn xóa câu này khỏi kho học?';

    if (!window.confirm(msg)) return;
    try {
      await api.deleteSentence(card.id, false);
      toast.info('Đã xóa thẻ khỏi kho học');
      await fetchList();
      onDataChanged();
    } catch {
      // api.ts đã tự bật Toast báo lỗi chi tiết
    }
  };

  const langTitle =
    lang === 'fr' ? '🇫🇷 Kho câu Tiếng Pháp' : '🇬🇧 Kho câu Tiếng Anh';

  const filterTabs: Array<{ id: SentenceFilterMode; label: string }> = [
    { id: 'all', label: 'Tất cả câu' },
    {
      id: 'unanswered_questions',
      label: '❓ Câu hỏi chưa có trả lời',
    },
    { id: 'due', label: '⏰ Cần ôn / Câu mới' },
    { id: 'paired', label: '💬 Cặp Hỏi–Đáp' },
  ];

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-900">{langTitle}</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Hiển thị {items.length} / {total} thẻ · Hỗ trợ tìm kiếm không dấu & bổ sung câu trả lời bất kỳ lúc nào.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setModalMode({ type: 'CREATE', lang })}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold shadow-xs transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          Thêm câu / Cặp Hỏi–Đáp
        </button>
      </div>

      {/* Bộ lọc tab & Ô tìm kiếm không dấu */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                filter === tab.id
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'bg-slate-100 hover:bg-slate-200/80 text-slate-700'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm không dấu (VD: lecole, quyet dinh)..."
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-xs sm:text-sm focus:outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {/* Danh sách thẻ câu */}
      {loading ? (
        <div className="py-14 text-center text-sm text-slate-500">
          Đang tải danh sách câu...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 py-14 px-6 text-center space-y-2">
          <div className="text-base font-bold text-slate-800">
            Không tìm thấy câu nào khớp bộ lọc hiện tại
          </div>
          <p className="text-xs text-slate-500">
            {filter === 'unanswered_questions'
              ? 'Tuyệt vời! Hiện không có câu hỏi nào bị thiếu câu trả lời.'
              : 'Hãy thêm câu mới hoặc đồng bộ từ File Master ở tab Import.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((card) => {
            const sched = formatReviewSchedule(card);
            const isAnswer = card.sentenceRole === 'ANSWER';

            return (
              <div
                key={card.id}
                className={`bg-white rounded-2xl border p-4 shadow-2xs transition ${
                  isAnswer
                    ? 'ml-4 sm:ml-8 border-teal-200 bg-teal-50/20'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5 flex-1 min-w-[240px]">
                    <div className="flex flex-wrap items-center gap-2">
                      {card.externalId && (
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                          {card.externalId}
                        </span>
                      )}

                      {card.sentenceRole === 'QUESTION' && !card.hasAnswer && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                          <HelpCircle className="w-3 h-3" />
                          Câu hỏi (Chưa có trả lời)
                        </span>
                      )}

                      {card.sentenceRole === 'QUESTION' && card.hasAnswer && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-900 border border-indigo-300">
                          <MessageCircle className="w-3 h-3" />
                          Câu hỏi (1/2)
                        </span>
                      )}

                      {card.sentenceRole === 'ANSWER' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-100 text-teal-900 border border-teal-300">
                          ↳ Câu trả lời (2/2)
                        </span>
                      )}

                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${sched.badgeClass}`}
                      >
                        {sched.text}
                      </span>

                      <span className="text-[11px] font-semibold text-slate-500">
                        Level {card.memoryLevel}/7
                      </span>
                    </div>

                    <div className="text-sm sm:text-base text-slate-800 leading-relaxed">
                      {renderInlineViHighlight(card.viText, card.phrases)}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          speakFullSentence(card.targetText, card.lang)
                        }
                        className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-100 text-slate-600 hover:text-emerald-800 transition cursor-pointer shrink-0"
                        title="Nghe phát âm câu này"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                      </button>
                      <span className="text-sm sm:text-base font-bold text-slate-950">
                        {card.targetText}
                      </span>
                    </div>

                    {card.note && (
                      <div className="text-xs text-slate-500 italic">
                        Ghi chú: {card.note}
                      </div>
                    )}
                  </div>

                  {/* Các nút thao tác trên dòng */}
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {card.sentenceRole === 'QUESTION' && !card.hasAnswer && (
                      <button
                        type="button"
                        onClick={() =>
                          setModalMode({
                            type: 'ATTACH_ANSWER',
                            questionCard: card,
                          })
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-400 text-amber-950 text-xs font-bold transition cursor-pointer"
                      >
                        <PlusCircle className="w-3.5 h-3.5" />
                        Thêm câu trả lời
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setModalMode({ type: 'EDIT', card })}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Sửa
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDelete(card)}
                      className="p-1.5 rounded-xl text-slate-400 hover:text-rose-700 hover:bg-rose-50 transition cursor-pointer"
                      title="Xóa thẻ này"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {modalMode && (
        <QuickEditModal
          modal={modalMode}
          onClose={() => setModalMode(null)}
          onSaved={async () => {
            setModalMode(null);
            await fetchList();
            onDataChanged();
          }}
        />
      )}
    </div>
  );
};
