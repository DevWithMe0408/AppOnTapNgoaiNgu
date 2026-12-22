import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  FileUp,
  RefreshCw,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type {
  ImportExistingCardSummary,
  ImportPreviewResponseDTO,
  ImportResolutionChoice,
  ImportRowPreviewDTO,
  Language,
  ParsedSentencePayload,
  PhraseHighlight,
} from '../../shared/types';
import { api } from '../lib/api';
import { getPhraseColorTheme } from '../lib/phrase-colors';
import { toast } from '../lib/toast';

interface ImportViewProps {
  defaultLang: Language;
  initialPreview?: ImportPreviewResponseDTO | null;
  onConsumeInitialPreview?: () => void;
  onImportCommitted: () => void;
}

type PreviewFilterTab = 'all' | 'conflicts' | 'new' | 'unchanged' | 'error';

function isConflictRow(row: ImportRowPreviewDTO): boolean {
  return (
    row.action === 'CONTENT_CONFLICT' ||
    row.action === 'ID_COLLISION' ||
    row.action === 'VI_SIMILAR' ||
    row.action === 'UPDATED'
  );
}

function buildDefaultResolutions(
  preview: ImportPreviewResponseDTO
): Record<number, ImportResolutionChoice> {
  const map: Record<number, ImportResolutionChoice> = {};
  for (const row of preview.rows) {
    if (isConflictRow(row)) {
      map[row.rowNumber] = row.defaultResolution ?? 'keep_local';
    }
  }
  return map;
}

function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderHighlightedViPreview(
  cleanViText: string,
  phrases: PhraseHighlight[]
): React.ReactNode {
  if (!phrases || phrases.length === 0) return cleanViText;
  const sorted = [...phrases]
    .filter(
      (p) =>
        p.viStartIdx >= 0 &&
        p.viEndIdx <= cleanViText.length &&
        p.viStartIdx < p.viEndIdx
    )
    .sort((a, b) => a.viStartIdx - b.viStartIdx);

  const out: React.ReactNode[] = [];
  let cursor = 0;
  sorted.forEach((p, idx) => {
    if (p.viStartIdx < cursor) return;
    if (p.viStartIdx > cursor) {
      out.push(cleanViText.slice(cursor, p.viStartIdx));
    }
    const theme = getPhraseColorTheme(p.colorSlot);
    out.push(
      <span key={idx} className={theme.viHighlight}>
        {cleanViText.slice(p.viStartIdx, p.viEndIdx)}
      </span>
    );
    cursor = p.viEndIdx;
  });
  if (cursor < cleanViText.length) {
    out.push(cleanViText.slice(cursor));
  }
  return out;
}

function renderParsedPairPreview(
  parsed: ParsedSentencePayload,
  note?: string | null
) {
  return (
    <div className="space-y-1">
      <div className="text-xs sm:text-sm text-slate-800 leading-relaxed">
        {renderHighlightedViPreview(parsed.cleanViText, parsed.phrases)}
      </div>
      <div className="text-xs sm:text-sm font-semibold text-slate-900">
        {parsed.cleanTargetText}
      </div>
      {parsed.phrases.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {parsed.phrases.map((p, i) => {
            const theme = getPhraseColorTheme(p.colorSlot);
            return (
              <span
                key={i}
                className={`text-[10px] px-1.5 py-0.5 rounded-md font-medium ${theme.badge}`}
              >
                #{p.colorSlot}: {p.targetPhraseText}
              </span>
            );
          })}
        </div>
      )}
      {note && (
        <div className="text-[11px] text-slate-500 italic">Ghi chú: {note}</div>
      )}
    </div>
  );
}

function renderExistingCardPreview(card: ImportExistingCardSummary) {
  return (
    <div className="space-y-1">
      <div className="text-xs sm:text-sm text-slate-800 leading-relaxed">
        {renderHighlightedViPreview(card.viText, card.phrases)}
      </div>
      <div className="text-xs sm:text-sm font-semibold text-slate-900">
        {card.targetText}
      </div>
      {card.phrases.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {card.phrases.map((p, i) => {
            const theme = getPhraseColorTheme(p.colorSlot);
            return (
              <span
                key={i}
                className={`text-[10px] px-1.5 py-0.5 rounded-md font-medium ${theme.badge}`}
              >
                #{p.colorSlot}: {p.targetPhraseText}
              </span>
            );
          })}
        </div>
      )}
      {card.note && (
        <div className="text-[11px] text-slate-500 italic">
          Ghi chú: {card.note}
        </div>
      )}
      <div className="text-[10px] text-slate-500 pt-0.5">
        SRS: Lv.{card.memoryLevel} ({card.repetitionCount} lần ôn)
        {card.externalId ? ` · Mã: ${card.externalId}` : ''}
        {card.contentUpdatedAt
          ? ` · Sửa: ${formatIsoShort(card.contentUpdatedAt)}`
          : ''}
      </div>
    </div>
  );
}

export const ImportView: React.FC<ImportViewProps> = ({
  defaultLang,
  initialPreview,
  onConsumeInitialPreview,
  onImportCommitted,
}) => {
  const [langDefault, setLangDefault] = useState<Language>(defaultLang);
  const [rawContent, setRawContent] = useState('');
  const [preview, setPreview] = useState<ImportPreviewResponseDTO | null>(null);
  const [resolutions, setResolutions] = useState<
    Record<number, ImportResolutionChoice>
  >({});
  const [filterTab, setFilterTab] = useState<PreviewFilterTab>('all');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const applyPreviewResult = (res: ImportPreviewResponseDTO) => {
    setPreview(res);
    setResolutions(buildDefaultResolutions(res));
    setFilterTab(res.conflictCount > 0 ? 'conflicts' : 'all');
  };

  useEffect(() => {
    if (initialPreview) {
      applyPreviewResult(initialPreview);
      onConsumeInitialPreview?.();
    }
  }, [initialPreview, onConsumeInitialPreview]);

  const notifyPreviewOutcome = (
    res: ImportPreviewResponseDTO,
    sourceLabel: string
  ) => {
    if (res.rows.length === 0) {
      toast.warning(`${sourceLabel} không có dòng dữ liệu nào`, {
        description:
          'Nội dung đang trống hoặc chỉ có duy nhất dòng tiêu đề cột (Header).',
        hint: 'Hãy kiểm tra lại file CSV xem đã có các dòng câu học bên dưới dòng tiêu đề chưa.',
      });
      return;
    }

    if (res.errorCount > 0) {
      const errRows = res.rows.filter((r) => r.action === 'ERROR');
      const sampleText = errRows
        .slice(0, 3)
        .map(
          (r) =>
            `• Dòng ${r.rowNumber}${r.externalId ? ` (${r.externalId})` : ''}: ${r.errorMessage}`
        )
        .join('\n');
      toast.error(
        `Phát hiện ${res.errorCount}/${res.rows.length} dòng lỗi định dạng!`,
        {
          description: sampleText,
          hint: 'Xem chi tiết các dòng tô đỏ ở bảng Xem trước bên dưới, sửa lại câu/dấu ngoặc trong file rồi bấm Phân tích lại.',
          durationMs: 11000,
        }
      );
      return;
    }

    if (res.conflictCount > 0) {
      toast.warning(
        `${sourceLabel}: Phát hiện ${res.conflictCount} dòng trùng/khác biệt cần bạn chọn`,
        {
          description: `➕ ${res.newCount} mới · ⚠️ ${res.conflictCount} cần chọn · ⏭️ ${res.unchangedCount} không đổi`,
          hint: 'Mặc định giữ bản hiện tại trên máy với câu trùng ngoại ngữ, và giữ cả 2 với câu đụng độ mã ID / trùng nghĩa Việt.',
        }
      );
      return;
    }

    toast.success(`Phân tích hợp lệ ${res.rows.length} dòng dữ liệu`, {
      description: `➕ ${res.newCount} mới · ⏭️ ${res.unchangedCount} không đổi`,
    });
  };

  const handleQuickSyncMaster = async () => {
    setCommitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const pre = await api.previewImport({
        langDefault,
        source: 'master_file',
      });

      if (pre.conflictCount > 0 || pre.errorCount > 0) {
        applyPreviewResult(pre);
        notifyPreviewOutcome(pre, 'File Master');
        setStatusMessage(
          `⚠️ Phát hiện ${pre.conflictCount} dòng cần bạn chọn giữ bản nào${
            pre.errorCount > 0 ? ` và ${pre.errorCount} dòng lỗi` : ''
          }. Đã dừng tự động ghi đè để bạn rà soát bên dưới.`
        );
        return;
      }

      const validRows = pre.rows.filter((r) => r.action !== 'ERROR');
      if (validRows.length === 0) {
        toast.warning('File Master hiện chưa có dòng dữ liệu nào.');
        return;
      }

      const res = await api.commitImport({
        rows: validRows,
        langDefault,
      });
      setStatusMessage(
        `✅ Đồng bộ File Master (${pre.rows.length} dòng) thành công: +${res.insertedCount} thẻ mới | ⏭️ ${res.skippedCount} thẻ không đổi (bỏ qua) | 📚 ${res.vocabUpsertedCount} mục từ/cụm.`
      );
      toast.success('Đồng bộ File Master thành công!', {
        description: `+${res.insertedCount} thẻ mới · ⏭️ ${res.skippedCount} bỏ qua`,
      });
      setPreview(null);
      onImportCommitted();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Lỗi đồng bộ File Master.'
      );
    } finally {
      setCommitting(false);
    }
  };

  const handlePreviewMaster = async () => {
    setLoadingPreview(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await api.previewImport({
        langDefault,
        source: 'master_file',
      });
      applyPreviewResult(res);
      notifyPreviewOutcome(res, 'File Master');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Không thể đọc File Master.'
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  const handlePreviewRaw = async () => {
    if (!rawContent.trim()) {
      const msg =
        'Vui lòng dán nội dung hoặc bấm "Chọn file .csv / .tsv / .txt" trước khi phân tích.';
      setErrorMessage(msg);
      toast.warning('Chưa có dữ liệu đầu vào', {
        description: msg,
        hint: 'Bạn cũng có thể bấm nút "Chèn mẫu thử" để xem cấu trúc mẫu.',
      });
      return;
    }
    setLoadingPreview(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await api.previewImport({
        langDefault,
        source: 'raw',
        rawContent,
      });
      applyPreviewResult(res);
      notifyPreviewOutcome(res, 'Dữ liệu nhập');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Lỗi phân tích dữ liệu.'
      );
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (/\.(xlsx|xls|ods|numbers|doc|docx|pdf)$/i.test(file.name)) {
      const msg = `File "${file.name}" là file nhị phân (không phải văn bản thuần CSV/TSV).`;
      setErrorMessage(msg);
      toast.error('Sai định dạng file tải lên', {
        description: msg,
        hint: 'Trong Excel hoặc Google Sheets, hãy vào File → Save As / Download → chọn "CSV UTF-8 (Comma delimited) (.csv)" rồi tải lại.',
      });
      e.target.value = '';
      return;
    }

    let text = '';
    try {
      text = await file.text();
    } catch (readErr) {
      const msg =
        readErr instanceof Error
          ? readErr.message
          : 'Không thể đọc nội dung file từ ổ đĩa.';
      setErrorMessage(msg);
      toast.error(`Không đọc được file "${file.name}"`, {
        description: msg,
        hint: 'Kiểm tra xem file có đang bị phần mềm khác khóa hay chưa tải xong từ OneDrive không.',
      });
      e.target.value = '';
      return;
    }

    if (text.includes('\uFFFD')) {
      toast.warning(
        `File "${file.name}" có ký tự sai bảng mã (không phải UTF-8)`,
        {
          description:
            'Phát hiện ký tự lỗi do file được lưu bằng bảng mã cũ (ANSI / Windows-1252).',
          hint: 'Hãy mở lại file trong Excel / Notepad và lưu lại với mã hóa "UTF-8" để không bị lỗi dấu Tiếng Việt & Tiếng Pháp.',
        }
      );
    }

    setRawContent(text);
    setErrorMessage(null);
    setStatusMessage(null);
    setLoadingPreview(true);
    try {
      const res = await api.previewImport({
        langDefault,
        source: 'raw',
        rawContent: text,
      });
      applyPreviewResult(res);
      notifyPreviewOutcome(res, `File "${file.name}"`);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Không thể phân tích file đã chọn.'
      );
    } finally {
      setLoadingPreview(false);
      e.target.value = '';
    }
  };

  const handleBulkResolution = (choice: ImportResolutionChoice | 'default') => {
    if (!preview) return;
    if (choice === 'default') {
      setResolutions(buildDefaultResolutions(preview));
      return;
    }
    const next: Record<number, ImportResolutionChoice> = {};
    for (const row of preview.rows) {
      if (isConflictRow(row)) {
        next[row.rowNumber] = choice;
      }
    }
    setResolutions(next);
  };

  const handleCommitPreview = async () => {
    if (!preview || preview.rows.length === 0) return;
    const validRows = preview.rows.filter((r) => r.action !== 'ERROR');
    if (validRows.length === 0) {
      toast.error('Không có dòng hợp lệ nào để lưu', {
        description:
          'Tất cả các dòng trong bảng Xem trước đều đang có lỗi định dạng.',
        hint: 'Hãy sửa các lỗi báo đỏ trong nội dung CSV rồi bấm Phân tích & Xem trước lại.',
      });
      return;
    }

    setCommitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await api.commitImport({
        rows: validRows,
        langDefault,
        resolutions,
      });
      const dupText =
        (res.duplicatedCount ?? 0) > 0
          ? ` (gồm ${res.duplicatedCount} thẻ giữ cả 2)`
          : '';
      const keptText =
        (res.keptLocalCount ?? 0) > 0
          ? ` | 🛡️ ${res.keptLocalCount} thẻ giữ bản trên máy`
          : '';
      setStatusMessage(
        `✅ Đã lưu Import hoàn tất: +${res.insertedCount} thẻ mới${dupText} | 🔄 ${res.updatedCount} thẻ cập nhật (giữ nguyên 100% SRS)${keptText} | ⏭️ ${res.skippedCount} thẻ bỏ qua.`
      );
      toast.success('Lưu dữ liệu Import thành công!', {
        description: `+${res.insertedCount} thẻ mới · 🔄 ${res.updatedCount} cập nhật (giữ SRS) · ⏭️ ${res.skippedCount} bỏ qua`,
      });
      setPreview(null);
      setResolutions({});
      onImportCommitted();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Lỗi khi lưu dữ liệu Import.'
      );
    } finally {
      setCommitting(false);
    }
  };

  const insertSampleSnippet = () => {
    const snippet =
      langDefault === 'fr'
        ? `Bạn thường làm gì [ở trường] vào buổi sáng? | Qu'est-ce que tu fais [à l'école] le matin ? | ở trường = à l'école\nTôi [không biết] câu trả lời này. | Je [1:ne] sais [1:pas] cette réponse. | không = ne ... pas`
        : `Tôi đã [1:quyết định] đi bộ [2:mặc dù] trời hơi lạnh. | [2:Even though] it was chilly, I [1:made up my mind] to walk. | quyết định = make up one's mind; mặc dù = even though`;
    setRawContent(snippet);
  };

  const filteredRows = useMemo(() => {
    if (!preview) return [];
    if (filterTab === 'all') return preview.rows;
    if (filterTab === 'conflicts') return preview.rows.filter(isConflictRow);
    if (filterTab === 'new') return preview.rows.filter((r) => r.action === 'NEW');
    if (filterTab === 'unchanged')
      return preview.rows.filter((r) => r.action === 'UNCHANGED');
    return preview.rows.filter((r) => r.action === 'ERROR');
  }, [preview, filterTab]);

  const plannedSummary = useMemo(() => {
    if (!preview) return { keepLocal: 0, useIncoming: 0, keepBoth: 0 };
    let keepLocal = 0;
    let useIncoming = 0;
    let keepBoth = 0;
    for (const r of preview.rows) {
      if (!isConflictRow(r)) continue;
      const choice = resolutions[r.rowNumber] ?? r.defaultResolution ?? 'keep_local';
      if (choice === 'keep_local') keepLocal++;
      else if (choice === 'use_incoming') useIncoming++;
      else keepBoth++;
    }
    return { keepLocal, useIncoming, keepBoth };
  }, [preview, resolutions]);

  const renderActionBadge = (row: ImportRowPreviewDTO) => {
    if (row.action === 'NEW') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
          ➕ Mới (Thêm mới)
        </span>
      );
    }
    if (row.action === 'CONTENT_CONFLICT' || row.action === 'UPDATED') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-950 border border-amber-300">
          🔄 Trùng câu · Khác nội dung
        </span>
      );
    }
    if (row.action === 'ID_COLLISION') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-orange-100 text-orange-950 border border-orange-300">
          ⚠️ Đụng độ mã ID
        </span>
      );
    }
    if (row.action === 'VI_SIMILAR') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-sky-100 text-sky-950 border border-sky-300">
          ℹ️ Trùng nghĩa Việt
        </span>
      );
    }
    if (row.action === 'UNCHANGED') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-300">
          ⏭️ Đã có & Không đổi
        </span>
      );
    }
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-900 border border-rose-300">
        ⚠️ Lỗi dữ liệu
      </span>
    );
  };

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 space-y-6">
      {/* Khối 1: Đồng bộ nhanh từ File Master */}
      <div className="bg-white rounded-2xl border-2 border-emerald-200 p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
            <Sparkles className="w-4 h-4" />
            Kiểm Tra Trùng Theo Nội Dung (Content-First)
          </div>
          <h2 className="text-lg font-bold text-slate-900">
            Đồng bộ từ File Master{' '}
            <code className="text-sm font-mono bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
              imports/master-data.csv
            </code>
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            App tự cấp ID nội bộ (<code className="font-mono">sync_uid</code>),
            không bao giờ tự ý ghi đè câu bạn đã sửa lúc học hay câu trùng mã ID
            từ file share. Nếu có khác biệt, bảng chọn sẽ tự mở để bạn quyết định.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handlePreviewMaster}
            disabled={loadingPreview || committing}
            className="px-3.5 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
          >
            <Eye className="w-4 h-4" />
            Xem trước Master
          </button>

          <button
            type="button"
            onClick={handleQuickSyncMaster}
            disabled={committing || loadingPreview}
            className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-xs transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${committing ? 'animate-spin' : ''}`}
            />
            {committing ? 'Đang kiểm tra...' : 'Đồng bộ ngay từ File Master'}
          </button>
        </div>
      </div>

      {statusMessage && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-sm font-medium">
          {statusMessage}
        </div>
      )}

      {errorMessage && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-300 text-rose-900 text-sm font-medium">
          {errorMessage}
        </div>
      )}

      {/* Khối 2: Tải file CSV/TSV/TXT hoặc Dán văn bản trực tiếp */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Nhập từ File bất kỳ (.csv, .tsv, .txt) hoặc Dán văn bản
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Hỗ trợ file CSV (có hoặc không có cột <code className="font-mono">external_id</code>) hoặc dán nhanh dạng:{' '}
              <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
                Câu Việt [cụm] | Câu Anh/Pháp [phrase] | cụm = phrase
              </code>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={langDefault}
              onChange={(e) => setLangDefault(e.target.value as Language)}
              className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-white"
            >
              <option value="en">Ngôn ngữ mặc định: 🇬🇧 Tiếng Anh</option>
              <option value="fr">Ngôn ngữ mặc định: 🇫🇷 Tiếng Pháp</option>
            </select>

            <button
              type="button"
              onClick={insertSampleSnippet}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold cursor-pointer"
            >
              Chèn mẫu thử
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.tsv,.txt"
              onChange={handleFileUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-1.5 rounded-xl border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              Chọn file .csv / .tsv / .txt
            </button>
          </div>
        </div>

        <textarea
          rows={5}
          value={rawContent}
          onChange={(e) => setRawContent(e.target.value)}
          placeholder="Dán dữ liệu CSV / TSV hoặc danh sách câu ngăn cách bởi dấu | vào đây..."
          className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs sm:text-sm font-mono focus:outline-none focus:border-indigo-500"
        />

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handlePreviewRaw}
            disabled={loadingPreview}
            className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 shadow-xs transition cursor-pointer disabled:opacity-50"
          >
            <Eye className="w-4 h-4" />
            {loadingPreview ? 'Đang phân tích...' : 'Phân tích & Xem trước (Preview)'}
          </button>
        </div>
      </div>

      {/* Khối 3: Bảng Xem Trước & Chọn giữ bản ghi khi có xung đột */}
      {preview && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Bộ lọc tab */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {
                    id: 'all',
                    label: `Tất cả (${preview.rows.length})`,
                    activeCls: 'bg-slate-900 text-white border-slate-900',
                  },
                  {
                    id: 'conflicts',
                    label: `⚠️ Cần chọn (${preview.conflictCount})`,
                    activeCls: 'bg-amber-600 text-white border-amber-600',
                  },
                  {
                    id: 'new',
                    label: `➕ Mới (${preview.newCount})`,
                    activeCls: 'bg-emerald-600 text-white border-emerald-600',
                  },
                  {
                    id: 'unchanged',
                    label: `⏭️ Không đổi (${preview.unchangedCount})`,
                    activeCls: 'bg-slate-600 text-white border-slate-600',
                  },
                  ...(preview.errorCount > 0
                    ? [
                        {
                          id: 'error' as PreviewFilterTab,
                          label: `❌ Lỗi (${preview.errorCount})`,
                          activeCls: 'bg-rose-600 text-white border-rose-600',
                        },
                      ]
                    : []),
                ] as Array<{
                  id: PreviewFilterTab;
                  label: string;
                  activeCls: string;
                }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterTab(tab.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold border transition cursor-pointer ${
                    filterTab === tab.id
                      ? tab.activeCls
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleCommitPreview}
              disabled={
                committing ||
                preview.rows.filter((r) => r.action !== 'ERROR').length === 0
              }
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              <UploadCloud className="w-4 h-4" />
              {committing ? 'Đang lưu...' : 'Xác nhận Lưu theo lựa chọn'}
            </button>
          </div>

          {/* Thanh chọn nhanh hàng loạt khi có xung đột */}
          {preview.conflictCount > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-950">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    Có {preview.conflictCount} dòng trùng/khác biệt — Đang chọn:{' '}
                    <strong>{plannedSummary.keepLocal} giữ trên máy</strong> ·{' '}
                    <strong>{plannedSummary.useIncoming} lấy từ file</strong> ·{' '}
                    <strong>{plannedSummary.keepBoth} giữ cả 2</strong>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleBulkResolution('keep_local')}
                    className="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-[11px] font-semibold cursor-pointer"
                  >
                    Tất cả: Giữ trên máy
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkResolution('use_incoming')}
                    className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-semibold cursor-pointer"
                  >
                    Tất cả: Lấy từ file (giữ SRS)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkResolution('keep_both')}
                    className="px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-100 border border-indigo-300 text-indigo-900 text-[11px] font-semibold cursor-pointer"
                  >
                    Tất cả: Giữ cả 2
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkResolution('default')}
                    className="px-2.5 py-1 rounded-lg bg-transparent hover:bg-amber-100 text-amber-900 text-[11px] font-semibold underline cursor-pointer"
                  >
                    Khôi phục mặc định
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Danh sách từng dòng Preview */}
          <div className="space-y-3">
            {filteredRows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 border border-slate-200 rounded-xl">
                Không có dòng nào trong mục lọc này.
              </div>
            ) : (
              filteredRows.map((row) => {
                const conflict = isConflictRow(row);
                const selectedChoice =
                  resolutions[row.rowNumber] ??
                  row.defaultResolution ??
                  'keep_local';

                return (
                  <div
                    key={row.rowNumber}
                    className={`rounded-2xl border p-3.5 sm:p-4 space-y-3 ${
                      row.action === 'ERROR'
                        ? 'border-rose-300 bg-rose-50/70'
                        : conflict
                          ? 'border-amber-300 bg-amber-50/20'
                          : 'border-slate-200 bg-white'
                    }`}
                  >
                    {/* Dòng tiêu đề thẻ */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-slate-800">
                          Dòng {row.rowNumber}
                        </span>
                        <span className="font-semibold">
                          {row.lang === 'fr' ? '🇫🇷 FR' : '🇬🇧 EN'}
                        </span>
                        <span className="text-slate-600 font-medium">
                          {row.type === 'QA_PAIR'
                            ? '💬 Cặp Hỏi–Đáp'
                            : row.type === 'QUESTION_ONLY'
                              ? '❓ Câu hỏi lẻ'
                              : '📘 Câu đơn'}
                        </span>
                        {row.externalId && (
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            {row.externalId}
                          </span>
                        )}
                        {renderActionBadge(row)}
                      </div>

                      {/* 3 nút chọn khi có xung đột */}
                      {conflict && (
                        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-0.5 border border-slate-200 gap-0.5">
                          {(
                            [
                              {
                                id: 'keep_local',
                                label: 'Giữ trên máy',
                                activeCls:
                                  'bg-slate-800 text-white shadow-2xs',
                              },
                              {
                                id: 'use_incoming',
                                label: 'Lấy từ file (giữ SRS)',
                                activeCls:
                                  'bg-amber-600 text-white shadow-2xs',
                              },
                              {
                                id: 'keep_both',
                                label: 'Giữ cả 2',
                                activeCls:
                                  'bg-indigo-600 text-white shadow-2xs',
                              },
                            ] as Array<{
                              id: ImportResolutionChoice;
                              label: string;
                              activeCls: string;
                            }>
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                setResolutions((prev) => ({
                                  ...prev,
                                  [row.rowNumber]: opt.id,
                                }))
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                                selectedChoice === opt.id
                                  ? opt.activeCls
                                  : 'text-slate-700 hover:bg-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {row.actionReason && (
                      <div className="text-xs text-slate-600">
                        {row.actionReason}
                      </div>
                    )}
                    {row.errorMessage && (
                      <div className="text-xs text-rose-700 font-semibold">
                        {row.errorMessage}
                      </div>
                    )}

                    {/* Nếu là xung đột -> Hiện so sánh 2 cột Máy vs File */}
                    {conflict && (row.existingCard || row.existingAnswerCard) ? (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div
                          className={`p-3 rounded-xl border-2 space-y-2 ${
                            selectedChoice === 'keep_local' ||
                            selectedChoice === 'keep_both'
                              ? 'border-slate-400 bg-slate-50/90'
                              : 'border-slate-200 bg-slate-50/40 opacity-75'
                          }`}
                        >
                          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            💻 Bản hiện tại trên máy
                          </div>
                          {row.existingCard ? (
                            renderExistingCardPreview(row.existingCard)
                          ) : (
                            <div className="text-xs text-slate-400 italic">
                              (Chưa có câu hỏi trên máy)
                            </div>
                          )}
                          {row.existingAnswerCard && (
                            <div className="pl-3 border-l-2 border-teal-400 space-y-1 pt-1">
                              <div className="text-[10px] font-bold uppercase text-teal-700">
                                ↳ Câu trả lời hiện tại (2/2):
                              </div>
                              {renderExistingCardPreview(row.existingAnswerCard)}
                            </div>
                          )}
                        </div>

                        <div
                          className={`p-3 rounded-xl border-2 space-y-2 ${
                            selectedChoice === 'use_incoming' ||
                            selectedChoice === 'keep_both'
                              ? 'border-amber-400 bg-amber-50/50'
                              : 'border-slate-200 bg-white opacity-75'
                          }`}
                        >
                          <div className="text-[11px] font-bold uppercase tracking-wider text-amber-900">
                            📄 Bản trong file Import
                          </div>
                          {row.primaryParsed &&
                            renderParsedPairPreview(row.primaryParsed, row.note)}
                          {row.answerParsed && (
                            <div className="pl-3 border-l-2 border-teal-400 space-y-1 pt-1">
                              <div className="text-[10px] font-bold uppercase text-teal-700">
                                ↳ Câu trả lời trong file (2/2):
                              </div>
                              {renderParsedPairPreview(row.answerParsed)}
                            </div>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {row.primaryParsed ? (
                          renderParsedPairPreview(row.primaryParsed, row.note)
                        ) : (
                          <div className="text-xs text-slate-500">
                            {row.rawViText}
                          </div>
                        )}
                        {row.answerParsed && (
                          <div className="pl-3 border-l-2 border-teal-400 space-y-1">
                            <div className="text-[10px] font-bold uppercase text-teal-700">
                              ↳ Câu trả lời đi kèm (2/2):
                            </div>
                            {renderParsedPairPreview(row.answerParsed)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              Mọi thao tác lưu được thực thi nguyên tử trong 1 SQLite Transaction
              duy nhất (an toàn tuyệt đối cho OneDrive).
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
