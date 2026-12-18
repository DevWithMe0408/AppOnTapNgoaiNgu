import React, { useState } from 'react';
import { Save, X } from 'lucide-react';
import type { Language, SentenceCardDTO } from '../../shared/types';
import {
  reconstructBracketedSentence,
  validatePhraseBrackets,
} from '../../shared/phrase-parser';
import { api } from '../lib/api';
import { toast } from '../lib/toast';

export type QuickModalMode =
  | { type: 'EDIT'; card: SentenceCardDTO }
  | { type: 'ATTACH_ANSWER'; questionCard: SentenceCardDTO }
  | { type: 'CREATE'; lang: Language };

interface QuickEditModalProps {
  modal: QuickModalMode;
  onClose: () => void;
  onSaved: (result: {
    updatedCard?: SentenceCardDTO;
    questionCard?: SentenceCardDTO;
    answerCard?: SentenceCardDTO;
    createdCards?: SentenceCardDTO[];
  }) => void;
}

export const QuickEditModal: React.FC<QuickEditModalProps> = ({
  modal,
  onClose,
  onSaved,
}) => {
  const initialEditValues = () => {
    if (modal.type === 'EDIT') {
      const rebuilt = reconstructBracketedSentence(
        modal.card.viText,
        modal.card.targetText,
        modal.card.tokens,
        modal.card.phrases
      );
      const phrasesStr = modal.card.phrases
        .filter((p) => p.baseVi && p.baseTarget)
        .map((p) => `${p.baseVi} = ${p.baseTarget}`)
        .join('; ');
      return {
        createMode: 'STANDALONE' as 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR',
        viText: rebuilt.bracketedVi,
        targetText: rebuilt.bracketedTarget,
        phrasesText: phrasesStr,
        answerViText: '',
        answerTargetText: '',
        note: modal.card.note ?? '',
      };
    }
    return {
      createMode: 'STANDALONE' as 'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR',
      viText: '',
      targetText: '',
      phrasesText: '',
      answerViText: '',
      answerTargetText: '',
      note:
        modal.type === 'ATTACH_ANSWER'
          ? (modal.questionCard.note ?? '')
          : '',
    };
  };

  const init = initialEditValues();
  const [createMode, setCreateMode] = useState<
    'STANDALONE' | 'QUESTION_ONLY' | 'QA_PAIR'
  >(init.createMode);
  const [viText, setViText] = useState(init.viText);
  const [targetText, setTargetText] = useState(init.targetText);
  const [phrasesText, setPhrasesText] = useState(init.phrasesText);
  const [answerViText, setAnswerViText] = useState(init.answerViText);
  const [answerTargetText, setAnswerTargetText] = useState(
    init.answerTargetText
  );
  const [note, setNote] = useState(init.note);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lang: Language =
    modal.type === 'EDIT'
      ? modal.card.lang
      : modal.type === 'ATTACH_ANSWER'
        ? modal.questionCard.lang
        : modal.lang;

  const langName = lang === 'fr' ? 'Tiếng Pháp' : 'Tiếng Anh';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Kiểm tra sớm cú pháp ngoặc vuông [cụm] / [1:cụm] ngay trên trình duyệt để chỉ rõ chỗ sửa
    if (modal.type !== 'ATTACH_ANSWER') {
      const primaryErr = validatePhraseBrackets(viText, targetText);
      if (primaryErr) {
        setError(primaryErr);
        toast.error('Lỗi cú pháp đánh dấu cụm [...]', {
          description: primaryErr,
          hint: 'Mỗi cụm bọc [cụm] ở câu Tiếng Việt cần có 1 cụm [phrase] tương ứng ở câu Ngoại ngữ.',
        });
        return;
      }
    }

    if (
      modal.type === 'ATTACH_ANSWER' ||
      (modal.type === 'CREATE' && createMode === 'QA_PAIR')
    ) {
      const ansErr = validatePhraseBrackets(
        answerViText,
        answerTargetText,
        'Phần Câu trả lời'
      );
      if (ansErr) {
        setError(ansErr);
        toast.error('Lỗi cú pháp đánh dấu cụm ở Câu trả lời', {
          description: ansErr,
          hint: 'Kiểm tra lại cặp dấu [ và ] trong ô Câu trả lời Tiếng Việt và Ngoại ngữ.',
        });
        return;
      }
    }

    setSaving(true);

    try {
      if (modal.type === 'EDIT') {
        const res = await api.updateSentence(modal.card.id, {
          viText,
          targetText,
          phrasesText: phrasesText || null,
          note: note || null,
        });
        toast.success('Đã cập nhật nội dung câu (giữ nguyên 100% SRS)');
        onSaved({ updatedCard: res.updated });
      } else if (modal.type === 'ATTACH_ANSWER') {
        const res = await api.attachAnswer(modal.questionCard.id, {
          answerViText,
          answerTargetText,
          answerPhrasesText: phrasesText || null,
          note: note || null,
        });
        toast.success('Đã bổ sung câu trả lời & ghép cặp Hỏi–Đáp!');
        onSaved({
          questionCard: res.questionCard,
          answerCard: res.answerCard,
        });
      } else {
        const res = await api.createSentence({
          lang: modal.lang,
          mode: createMode,
          viText,
          targetText,
          phrasesText: phrasesText || null,
          answerViText: createMode === 'QA_PAIR' ? answerViText : null,
          answerTargetText: createMode === 'QA_PAIR' ? answerTargetText : null,
          note: note || null,
        });
        toast.success(`Đã thêm mới ${res.created.length} thẻ vào kho học!`);
        onSaved({ createdCards: res.created });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi khi lưu dữ liệu.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h3 className="text-lg font-bold text-slate-900">
            {modal.type === 'EDIT' &&
              `Sửa nhanh câu (${langName} · Giữ nguyên 100% SRS)`}
            {modal.type === 'ATTACH_ANSWER' &&
              `Bổ sung câu trả lời cho câu hỏi (${langName})`}
            {modal.type === 'CREATE' && `Thêm câu mới (${langName})`}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="px-4 py-2.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-800 text-sm">
              {error}
            </div>
          )}

          {modal.type === 'ATTACH_ANSWER' && (
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-sm space-y-1">
              <div className="text-xs font-bold uppercase text-slate-400">
                Câu hỏi hiện tại (Level {modal.questionCard.memoryLevel}/7):
              </div>
              <div className="font-semibold text-slate-900">
                {modal.questionCard.targetText}
              </div>
              <div className="text-slate-600">{modal.questionCard.viText}</div>
            </div>
          )}

          {modal.type === 'CREATE' && (
            <div>
              <label className="block text-xs font-bold uppercase text-slate-500 mb-1.5">
                Phân loại thẻ:
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'STANDALONE', label: 'Câu ví dụ đơn' },
                  { id: 'QUESTION_ONLY', label: 'Câu hỏi (Chưa trả lời)' },
                  { id: 'QA_PAIR', label: 'Cặp Hỏi – Đáp' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCreateMode(tab.id as any)}
                    className={`py-2 px-3 rounded-xl border text-xs font-semibold transition cursor-pointer ${
                      createMode === tab.id
                        ? 'bg-indigo-50 border-indigo-500 text-indigo-900'
                        : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {modal.type !== 'ATTACH_ANSWER' && (
            <>
              <div>
                <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
                  Câu Tiếng Việt (Dùng [cụm] hoặc [1:cụm] [2:cụm] để highlight):
                </label>
                <textarea
                  rows={2}
                  required
                  value={viText}
                  onChange={(e) => setViText(e.target.value)}
                  placeholder="VD: Bạn thường làm gì [ở trường] vào buổi sáng?"
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
                  Câu {langName} chuẩn (Dùng [cụm] hoặc [1:cụm] để đóng khung cụm lớp 2):
                </label>
                <textarea
                  rows={2}
                  required
                  value={targetText}
                  onChange={(e) => setTargetText(e.target.value)}
                  placeholder={
                    lang === 'fr'
                      ? "VD: Qu'est-ce que tu fais [à l'école] le matin ?"
                      : 'VD: How do you usually [deal with stress] at work?'
                  }
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:border-indigo-500"
                />
              </div>
            </>
          )}

          {(modal.type === 'ATTACH_ANSWER' ||
            (modal.type === 'CREATE' && createMode === 'QA_PAIR')) && (
            <div className="space-y-3 pt-2 border-t border-slate-200">
              <div>
                <label className="block text-xs font-bold uppercase text-teal-700 mb-1">
                  Câu Trả lời Tiếng Việt (Có thể dùng [cụm]):
                </label>
                <textarea
                  rows={2}
                  required
                  value={answerViText}
                  onChange={(e) => setAnswerViText(e.target.value)}
                  placeholder="VD: Tôi thường [đi dạo] một vòng ngắn."
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:border-teal-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold uppercase text-teal-700 mb-1">
                  Câu Trả lời {langName} chuẩn (Có thể dùng [cụm]):
                </label>
                <textarea
                  rows={2}
                  required
                  value={answerTargetText}
                  onChange={(e) => setAnswerTargetText(e.target.value)}
                  placeholder={
                    lang === 'fr'
                      ? "VD: J'étudie le français [avec mes amis]."
                      : 'VD: I usually [take a walk] for a short while.'
                  }
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:border-teal-500"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold uppercase text-slate-500 mb-1">
                Cụm từ nguyên mẫu (Tùy chọn):
              </label>
              <input
                type="text"
                value={phrasesText}
                onChange={(e) => setPhrasesText(e.target.value)}
                placeholder="VD: ở trường = à l'école"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase text-slate-500 mb-1">
                Ghi chú ngữ pháp (Tùy chọn):
              </label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Ghi chú hiển thị ở khung xanh..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
