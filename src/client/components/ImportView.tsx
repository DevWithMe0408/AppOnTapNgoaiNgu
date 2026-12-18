import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  FileUp,
  RefreshCw,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type {
  ImportPreviewResponseDTO,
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
  onImportCommitted: () => void;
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

function renderParsedPairPreview(parsed: ParsedSentencePayload) {
  return (
    <div className="space-y-1">
      <div className="text-sm text-slate-800 leading-relaxed">
        {renderHighlightedViPreview(parsed.cleanViText, parsed.phrases)}
      </div>
      <div className="text-sm font-semibold text-slate-900">
        {parsed.cleanTargetText}
      </div>
      {parsed.phrases.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {parsed.phrases.map((p, i) => {
            const theme = getPhraseColorTheme(p.colorSlot);
            return (
              <span
                key={i}
                className={`text-[11px] px-2 py-0.5 rounded-md font-medium ${theme.badge}`}
              >
                #{p.colorSlot}: {p.targetPhraseText}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const ImportView: React.FC<ImportViewProps> = ({
  defaultLang,
  onImportCommitted,
}) => {
  const [langDefault, setLangDefault] = useState<Language>(defaultLang);
  const [rawContent, setRawContent] = useState('');
  const [preview, setPreview] = useState<ImportPreviewResponseDTO | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

    toast.success(`Phân tích hợp lệ ${res.rows.length} dòng dữ liệu`, {
      description: `➕ ${res.newCount} mới · 🔄 ${res.updatedCount} cập nhật (giữ SRS) · ⏭️ ${res.unchangedCount} không đổi`,
    });
  };

  const handleQuickSyncMaster = async () => {
    setCommitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await api.syncMasterFile();
      setStatusMessage(
        `✅ Đồng bộ File Master (${res.totalRows} dòng) thành công: +${res.insertedCount} thẻ mới | 🔄 ${res.updatedCount} thẻ cập nhật (giữ nguyên 100% SRS) | ⏭️ ${res.skippedCount} thẻ không đổi (bỏ qua) | 📚 ${res.vocabUpsertedCount} mục từ/cụm.`
      );
      if ((res.errorCount ?? 0) > 0) {
        toast.warning(
          `Đồng bộ xong nhưng bỏ qua ${res.errorCount} dòng lỗi định dạng`,
          {
            description: (res.errorDetails ?? []).slice(0, 3).join('\n'),
            hint: 'Hãy kiểm tra lại các dòng báo lỗi trong imports/master-data.csv.',
          }
        );
      } else {
        toast.success('Đồng bộ File Master thành công!', {
          description: `+${res.insertedCount} thẻ mới · 🔄 ${res.updatedCount} cập nhật · ⏭️ ${res.skippedCount} bỏ qua`,
        });
      }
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
      setPreview(res);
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
      setPreview(res);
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
      toast.warning(`File "${file.name}" có ký tự sai bảng mã (không phải UTF-8)`, {
        description:
          'Phát hiện ký tự lỗi () do file được lưu bằng bảng mã cũ (ANSI / Windows-1252).',
        hint: 'Hãy mở lại file trong Excel / Notepad và lưu lại với mã hóa "UTF-8" để không bị lỗi dấu Tiếng Việt & Tiếng Pháp.',
      });
    }

    setRawContent(text);
    setErrorMessage(null);
    setLoadingPreview(true);
    try {
      const res = await api.previewImport({
        langDefault,
        source: 'raw',
        rawContent: text,
      });
      setPreview(res);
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

  const handleCommitPreview = async () => {
    if (!preview || preview.rows.length === 0) return;
    const validRows = preview.rows.filter((r) => r.action !== 'ERROR');
    if (validRows.length === 0) {
      toast.error('Không có dòng hợp lệ nào để lưu', {
        description: 'Tất cả các dòng trong bảng Xem trước đều đang có lỗi định dạng.',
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
      });
      setStatusMessage(
        `✅ Đã lưu Upsert hoàn tất: +${res.insertedCount} thẻ mới | 🔄 ${res.updatedCount} thẻ cập nhật (giữ nguyên 100% SRS) | ⏭️ ${res.skippedCount} thẻ không đổi (bỏ qua).`
      );
      toast.success('Lưu dữ liệu Import thành công!', {
        description: `+${res.insertedCount} thẻ mới · 🔄 ${res.updatedCount} cập nhật (giữ SRS) · ⏭️ ${res.skippedCount} bỏ qua`,
      });
      setPreview(null);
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

  const renderActionBadge = (row: ImportRowPreviewDTO) => {
    if (row.action === 'NEW') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
          ➕ Mới (Thêm mới)
        </span>
      );
    }
    if (row.action === 'UPDATED') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-950 border border-amber-300">
          🔄 Thay đổi (Giữ nguyên SRS)
        </span>
      );
    }
    if (row.action === 'UNCHANGED') {
      return (
        <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-300">
          ⏭️ Đã có & Không đổi (Bỏ qua)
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
      {/* Khối 1: Đồng bộ nhanh 1-click từ File Master chuẩn */}
      <div className="bg-white rounded-2xl border-2 border-emerald-200 p-5 sm:p-6 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
            <Sparkles className="w-4 h-4" />
            Đồng Bộ Lũy Tiến Kiểu Anki (Khuyến nghị)
          </div>
          <h2 className="text-lg font-bold text-slate-900">
            Đồng bộ từ File Nguồn Duy Nhất{' '}
            <code className="text-sm font-mono bg-slate-100 px-2 py-0.5 rounded border border-slate-200">
              imports/master-data.csv
            </code>
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            Tự động kiểm tra trùng 2 tầng (<code className="font-mono">external_id</code> &{' '}
            <code className="font-mono">dedup_key</code>): chỉ thêm câu mới, cập nhật nội dung/cụm highlight cho câu sửa đổi và{' '}
            <strong>bảo toàn 100% lịch sử SRS</strong>.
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
            <RefreshCw className={`w-4 h-4 ${committing ? 'animate-spin' : ''}`} />
            {committing ? 'Đang đồng bộ...' : 'Đồng bộ ngay từ File Master'}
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
              Hỗ trợ chuẩn CSV 9 cột hoặc dán nhanh từng dòng dạng:{' '}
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

      {/* Khối 3: Bảng Xem Trước (Preview) phân loại 3 trạng thái Upsert */}
      {preview && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
                ➕ Mới: {preview.newCount}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-950 border border-amber-300">
                🔄 Thay đổi (Giữ SRS): {preview.updatedCount}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-300">
                ⏭️ Không đổi (Bỏ qua): {preview.unchangedCount}
              </span>
              {preview.errorCount > 0 && (
                <span className="px-3 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-900 border border-rose-300">
                  ⚠️ Lỗi: {preview.errorCount}
                </span>
              )}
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
              {committing ? 'Đang lưu...' : 'Xác nhận Lưu Upsert vào SQLite'}
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                  <th className="py-2.5 px-3"># / Mã</th>
                  <th className="py-2.5 px-3">Trạng thái Upsert</th>
                  <th className="py-2.5 px-3">Loại</th>
                  <th className="py-2.5 px-3">Nội dung & Highlight Cụm</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {preview.rows.map((row) => (
                  <tr
                    key={row.rowNumber}
                    className={
                      row.action === 'ERROR'
                        ? 'bg-rose-50/80 hover:bg-rose-100/70'
                        : 'hover:bg-slate-50/70'
                    }
                  >
                    <td className="py-3 px-3 align-top whitespace-nowrap">
                      <div className="font-bold text-slate-700">
                        Dòng {row.rowNumber}
                      </div>
                      {row.externalId && (
                        <div className="font-mono text-[11px] text-slate-500">
                          {row.externalId}
                        </div>
                      )}
                      <div className="mt-1 font-semibold">
                        {row.lang === 'fr' ? '🇫🇷 FR' : '🇬🇧 EN'}
                      </div>
                    </td>

                    <td className="py-3 px-3 align-top whitespace-nowrap">
                      {renderActionBadge(row)}
                      {row.actionReason && (
                        <div className="text-[11px] text-slate-500 mt-1 max-w-[210px] whitespace-normal">
                          {row.actionReason}
                        </div>
                      )}
                      {row.errorMessage && (
                        <div className="text-[11px] text-rose-700 font-medium mt-1 max-w-[210px] whitespace-normal">
                          {row.errorMessage}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 align-top whitespace-nowrap font-semibold text-slate-700">
                      {row.type === 'QA_PAIR'
                        ? '💬 Cặp Hỏi–Đáp'
                        : row.type === 'QUESTION_ONLY'
                          ? '❓ Câu hỏi lẻ'
                          : '📘 Câu đơn'}
                    </td>

                    <td className="py-3 px-3 align-top space-y-2.5">
                      {row.primaryParsed ? (
                        renderParsedPairPreview(row.primaryParsed)
                      ) : (
                        <div className="text-slate-500">{row.rawViText}</div>
                      )}

                      {row.answerParsed && (
                        <div className="pl-3 border-l-2 border-teal-400 space-y-1">
                          <div className="text-[10px] font-bold uppercase text-teal-700">
                            ↳ Câu trả lời đi kèm (2/2):
                          </div>
                          {renderParsedPairPreview(row.answerParsed)}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-500">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>
              Mọi thao tác lưu được thực thi nguyên tử trong 1 SQLite Transaction duy nhất (an toàn tuyệt đối cho OneDrive).
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
