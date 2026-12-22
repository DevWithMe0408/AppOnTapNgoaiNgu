import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Cloud,
  Laptop,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type {
  SyncConflictChoice,
  SyncConflictItemDTO,
  SyncPreviewDTO,
} from '../../shared/types';

interface SyncConflictModalProps {
  preview: SyncPreviewDTO;
  resolving: boolean;
  onClose: () => void;
  onRefreshPreview: () => Promise<void>;
  onConfirmResolve: (
    resolutions: Record<string, SyncConflictChoice>
  ) => Promise<void>;
}

function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return 'Không rõ thời gian';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderKindLabel(kind: SyncConflictItemDTO['kind']): string {
  switch (kind) {
    case 'edit_vs_delete':
      return 'Máy này sửa · Drive đã xóa';
    case 'delete_vs_edit':
      return 'Máy này đã xóa · Drive sửa';
    case 'first_sync_mismatch':
      return 'Khác nội dung ở lần nối đồng bộ đầu tiên';
    default:
      return 'Cả 2 thiết bị cùng sửa nội dung';
  }
}

export const SyncConflictModal: React.FC<SyncConflictModalProps> = ({
  preview,
  resolving,
  onClose,
  onRefreshPreview,
  onConfirmResolve,
}) => {
  const [resolutions, setResolutions] = useState<
    Record<string, SyncConflictChoice>
  >({});
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const initial: Record<string, SyncConflictChoice> = {};
    for (const item of preview.conflicts) {
      // Mặc định gợi ý giữ bản trên máy hiện tại để người dùng chủ động rà soát
      initial[item.conflictKey] = 'keep_local';
    }
    setResolutions(initial);
  }, [preview]);

  const totalConflicts = preview.conflicts.length;
  const allResolved = useMemo(
    () =>
      preview.conflicts.every(
        (c) =>
          resolutions[c.conflictKey] === 'keep_local' ||
          resolutions[c.conflictKey] === 'use_remote'
      ),
    [preview.conflicts, resolutions]
  );

  const setAllChoice = (choice: SyncConflictChoice) => {
    const next: Record<string, SyncConflictChoice> = {};
    for (const item of preview.conflicts) {
      next[item.conflictKey] = choice;
    }
    setResolutions(next);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshPreview();
    } finally {
      setRefreshing(false);
    }
  };

  const hasAnyChange =
    totalConflicts > 0 ||
    preview.incomingNewCount > 0 ||
    preview.outgoingNewCount > 0 ||
    preview.autoPullUpdateCount > 0 ||
    preview.autoPushUpdateCount > 0 ||
    preview.autoPullDeleteCount > 0 ||
    preview.autoPushDeleteCount > 0 ||
    preview.incomingReviewLogsCount > 0 ||
    !preview.hasRemoteData;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-2.5 sm:p-4">
      <div className="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50/80">
          <div className="space-y-0.5">
            <div className="inline-flex items-center gap-2 text-base sm:text-lg font-bold text-slate-900">
              {totalConflicts > 0 ? (
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
              ) : (
                <Cloud className="w-5 h-5 text-indigo-600 shrink-0" />
              )}
              <span>
                {totalConflicts > 0
                  ? `Phát hiện ${totalConflicts} xung đột đồng bộ cần chọn`
                  : 'Xem trước thay đổi đồng bộ Cloud / Drive'}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Máy hiện tại: <strong>{preview.localDeviceName}</strong>
              {preview.remoteDeviceName && (
                <>
                  {' '}
                  ↔ Cloud: <strong>{preview.remoteDeviceName}</strong>
                </>
              )}
              {preview.remoteRevision !== null && (
                <> (Revision #{preview.remoteRevision})</>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={resolving}
            className="p-1.5 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition cursor-pointer disabled:opacity-40"
            aria-label="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {/* Tóm tắt các thay đổi 1 chiều tự động gộp an toàn */}
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
            <div className="text-xs font-bold text-slate-800 flex items-center justify-between gap-2">
              <span>Tóm tắt thay đổi tự động gộp (không cần chọn tay):</span>
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing || resolving}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3 h-3 ${refreshing ? 'animate-spin' : ''}`}
                />
                Tải lại
              </button>
            </div>

            {!preview.hasRemoteData ? (
              <p className="text-xs text-slate-600">
                Chưa có bản sao dữ liệu nào trên Cloud. Xác nhận đồng bộ sẽ tải{' '}
                <strong>{preview.outgoingNewCount} câu</strong> hiện có trên máy
                lên Cloud (Revision #1).
              </p>
            ) : !hasAnyChange ? (
              <div className="inline-flex items-center gap-1.5 text-xs text-emerald-700 font-semibold">
                <CheckCircle2 className="w-4 h-4" />
                Dữ liệu trên máy và trên Cloud đang khớp hoàn toàn.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2.5 rounded-xl bg-white border border-slate-200">
                  <div className="text-[10px] text-slate-500 inline-flex items-center gap-1">
                    <ArrowDownToLine className="w-3 h-3 text-emerald-600" />
                    Từ Cloud về
                  </div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    +{preview.incomingNewCount} mới · ~{preview.autoPullUpdateCount} sửa
                    {preview.autoPullDeleteCount > 0
                      ? ` · -${preview.autoPullDeleteCount} xóa`
                      : ''}
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-white border border-slate-200">
                  <div className="text-[10px] text-slate-500 inline-flex items-center gap-1">
                    <ArrowUpFromLine className="w-3 h-3 text-indigo-600" />
                    Từ máy lên Cloud
                  </div>
                  <div className="font-bold text-slate-900 mt-0.5">
                    +{preview.outgoingNewCount} mới · ~{preview.autoPushUpdateCount} sửa
                    {preview.autoPushDeleteCount > 0
                      ? ` · -${preview.autoPushDeleteCount} xóa`
                      : ''}
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-white border border-slate-200">
                  <div className="text-[10px] text-slate-500">Lịch sử ôn SRS</div>
                  <div className="font-bold text-emerald-800 mt-0.5">
                    +{preview.incomingReviewLogsCount} lượt mới (tự gộp)
                  </div>
                </div>

                <div
                  className={`p-2.5 rounded-xl border ${
                    totalConflicts > 0
                      ? 'bg-amber-50 border-amber-300'
                      : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <div className="text-[10px] text-slate-600">Xung đột thật</div>
                  <div
                    className={`font-bold mt-0.5 ${
                      totalConflicts > 0 ? 'text-amber-900' : 'text-emerald-800'
                    }`}
                  >
                    {totalConflicts > 0
                      ? `${totalConflicts} câu cần chọn`
                      : '0 xung đột'}
                  </div>
                </div>
              </div>
            )}

            <p className="text-[11px] text-slate-500">
              Lưu ý: Dù chọn giữ nội dung bản nào, toàn bộ lịch sử ôn tập SRS từ
              cả 2 thiết bị vẫn được gộp đầy đủ và tính lại tự động, không mất
              tiến độ học.
            </p>
          </div>

          {/* Danh sách xung đột cần người dùng chọn */}
          {totalConflicts > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-slate-800">
                  Chọn phiên bản nội dung bạn muốn giữ lại:
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAllChoice('keep_local')}
                    className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-800 text-[11px] font-semibold cursor-pointer"
                  >
                    Tất cả: Giữ máy này
                  </button>
                  <button
                    type="button"
                    onClick={() => setAllChoice('use_remote')}
                    className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-semibold cursor-pointer"
                  >
                    Tất cả: Lấy từ Cloud
                  </button>
                </div>
              </div>

              {preview.conflicts.map((item, idx) => {
                const selected = resolutions[item.conflictKey];
                return (
                  <div
                    key={item.conflictKey}
                    className="rounded-2xl border border-amber-300 bg-white overflow-hidden shadow-2xs"
                  >
                    <div className="px-3.5 py-2 bg-amber-50/90 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="font-bold text-amber-950 flex items-center gap-1.5">
                        <span>#{idx + 1}</span>
                        <span>{item.lang === 'fr' ? '🇫🇷 FR' : '🇬🇧 EN'}</span>
                        {item.pairGroupId && (
                          <span className="px-1.5 py-0.5 rounded bg-teal-100 text-teal-900 text-[10px]">
                            {item.pairOrder === 1 ? 'Hỏi (1/2)' : 'Đáp (2/2)'}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-semibold text-amber-900">
                        {renderKindLabel(item.kind)}
                      </span>
                    </div>

                    <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {/* Bản Local */}
                      <button
                        type="button"
                        onClick={() =>
                          setResolutions((prev) => ({
                            ...prev,
                            [item.conflictKey]: 'keep_local',
                          }))
                        }
                        className={`text-left p-3 rounded-xl border-2 transition cursor-pointer space-y-1.5 ${
                          selected === 'keep_local'
                            ? 'border-indigo-500 bg-indigo-50/60'
                            : 'border-slate-200 hover:border-slate-300 bg-slate-50/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-800">
                            <Laptop className="w-3.5 h-3.5" />
                            Giữ máy này ({preview.localDeviceName})
                          </span>
                          <span
                            className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                              selected === 'keep_local'
                                ? 'border-indigo-600 bg-indigo-600'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {selected === 'keep_local' && (
                              <span className="w-1.5 h-1.5 rounded-full bg-white" />
                            )}
                          </span>
                        </div>

                        {item.local.deletedAt ? (
                          <div className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 bg-rose-50 px-2 py-1 rounded-lg border border-rose-200">
                            <Trash2 className="w-3.5 h-3.5" />
                            Đã xóa câu này trên máy
                          </div>
                        ) : (
                          <>
                            <div className="text-xs text-slate-700">
                              {item.local.viText}
                            </div>
                            <div className="text-xs font-bold text-slate-900">
                              {item.local.targetText}
                            </div>
                            {item.local.note && (
                              <div className="text-[11px] text-slate-500 italic">
                                Ghi chú: {item.local.note}
                              </div>
                            )}
                          </>
                        )}

                        <div className="text-[10px] text-slate-500 pt-0.5">
                          Sửa: {formatIsoShort(item.local.contentUpdatedAt)} ·
                          SRS Lv.{item.local.memoryLevel}
                        </div>
                      </button>

                      {/* Bản Cloud */}
                      <button
                        type="button"
                        onClick={() =>
                          setResolutions((prev) => ({
                            ...prev,
                            [item.conflictKey]: 'use_remote',
                          }))
                        }
                        className={`text-left p-3 rounded-xl border-2 transition cursor-pointer space-y-1.5 ${
                          selected === 'use_remote'
                            ? 'border-emerald-500 bg-emerald-50/60'
                            : 'border-slate-200 hover:border-slate-300 bg-slate-50/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
                            <Cloud className="w-3.5 h-3.5" />
                            Lấy từ Cloud ({preview.remoteDeviceName ?? 'Drive'})
                          </span>
                          <span
                            className={`w-4 h-4 rounded-full border-2 flex items-center justify-center ${
                              selected === 'use_remote'
                                ? 'border-emerald-600 bg-emerald-600'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {selected === 'use_remote' && (
                              <span className="w-1.5 h-1.5 rounded-full bg-white" />
                            )}
                          </span>
                        </div>

                        {item.remote.deletedAt ? (
                          <div className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 bg-rose-50 px-2 py-1 rounded-lg border border-rose-200">
                            <Trash2 className="w-3.5 h-3.5" />
                            Đã xóa câu này trên Cloud
                          </div>
                        ) : (
                          <>
                            <div className="text-xs text-slate-700">
                              {item.remote.viText}
                            </div>
                            <div className="text-xs font-bold text-slate-900">
                              {item.remote.targetText}
                            </div>
                            {item.remote.note && (
                              <div className="text-[11px] text-slate-500 italic">
                                Ghi chú: {item.remote.note}
                              </div>
                            )}
                          </>
                        )}

                        <div className="text-[10px] text-slate-500 pt-0.5">
                          Sửa: {formatIsoShort(item.remote.contentUpdatedAt)} ·
                          SRS Lv.{item.remote.memoryLevel}
                        </div>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={resolving}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            Hủy
          </button>
          <button
            type="button"
            onClick={() => onConfirmResolve(resolutions)}
            disabled={resolving || (totalConflicts > 0 && !allResolved)}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 shadow-xs transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-4 h-4 ${resolving ? 'animate-spin' : ''}`}
            />
            {resolving
              ? 'Đang gộp & đồng bộ...'
              : totalConflicts > 0
                ? 'Xác nhận lựa chọn & Đồng bộ lên Cloud'
                : 'Đồng bộ ngay lên Cloud'}
          </button>
        </div>
      </div>
    </div>
  );
};
