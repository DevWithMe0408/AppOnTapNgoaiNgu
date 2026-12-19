# Hướng Dẫn Triển Khai Feature: Cá Nhân Hóa Cài Đặt & Đồng Bộ Local-First (`feature-DongBoCaNhanHoa-v1`)

> **Nhánh làm việc:** `feature-DongBoCaNhanHoa-v1` (tách từ `fix-01-LoiSoKhopTu`)  
> **Mục tiêu:** Thêm cài đặt cá nhân hóa (nổi bật là giới hạn câu mới theo ngày `10 / 15 / 20 / 25 / Không giới hạn`), chuẩn bị nền tảng dữ liệu **local-first / sync-ready** không cần server lưu tài khoản/mật khẩu, hỗ trợ **Xuất / Nhập Backup `.json`** và **đồng bộ ngầm qua thư mục Google Drive cá nhân (Private)** theo kiến trúc Adapter để sẵn sàng mở rộng lên Android / Web (`drive.appdata` OAuth) sau này.

---

## 1. Bối Cảnh & Nguyên Tắc Kiến Trúc (Bắt Buộc Tuân Thủ)

1. **Giữ nguyên 8 quy tắc bất biến trong [AGENTS.md](./AGENTS.md):**
   - Dùng **`node:sqlite` (`DatabaseSync`)** tích hợp sẵn trong Node.js (`>= 22.13`). Tuyệt đối **không** cài `better-sqlite3`, Prisma hay ORM cần C++ compiler.
   - An toàn SQLite trên OneDrive: `PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE; PRAGMA synchronous = NORMAL;`.
   - Tách riêng chế độ ngôn ngữ **`en` (Tiếng Anh)** và **`fr` (Tiếng Pháp)**.
   - Không làm thay đổi quy tắc chấm gõ `clean_key`, khung xanh, TTS, cặp Hỏi–Đáp hay Idempotent CSV Import hiện có.
2. **Triết lý Local-First (Server ít quản lý nhất):**
   - **Không xây dựng** bảng `users`, `password_hash`, `user_sessions` hay login/register trên server.
   - Mỗi máy tự lưu toàn bộ cài đặt, câu học và tiến độ SRS trong `data/learning.db`.
   - Khi mở rộng lên Android/Web sau này: **tài khoản Google (OAuth `drive.appdata`)** chính là mã định danh duy nhất của người dùng (Google lo phần đăng nhập & bảo mật).
   - Ở giai đoạn 1 (1 người dùng): dùng **`LocalFolderSyncAdapter`** trỏ tới một thư mục riêng (VD: thư mục Google Drive for Desktop chế độ Private, **tuyệt đối không mở link công khai**).
3. **Migration an toàn dữ liệu cũ:**
   - Không làm mất bất kỳ câu học, lịch sử `review_logs` hay tiến độ SRS nào đang có trong `data/learning.db`.
   - Kiểm tra cột tồn tại trước khi `ALTER TABLE` (idempotent migration).

---

## 2. Thiết Kế Dữ Liệu SQLite (`src/server/db.ts`)

### 2.1. Bảng mới: `app_settings` (1 dòng cấu hình duy nhất `id = 1`)

```sql
CREATE TABLE IF NOT EXISTS app_settings (
    id                           INTEGER PRIMARY KEY CHECK (id = 1),

    -- Định danh hồ sơ / thiết bị cục bộ (dùng khi merge & sync)
    profile_id                   TEXT NOT NULL,
    device_id                    TEXT NOT NULL,
    device_name                  TEXT NOT NULL DEFAULT 'Desktop',
    display_name                 TEXT NOT NULL DEFAULT 'Bạn',
    default_lang                 TEXT NOT NULL DEFAULT 'en' CHECK (default_lang IN ('en', 'fr')),
    study_goal_note              TEXT NULL,

    -- Giới hạn học tập hàng ngày (tách riêng EN / FR)
    -- 0 = Không giới hạn; UI cung cấp các mức chọn nhanh: 10, 15, 20, 25, 0 (Không giới hạn)
    daily_new_limit_en           INTEGER NOT NULL DEFAULT 15 CHECK (daily_new_limit_en >= 0),
    daily_new_limit_fr           INTEGER NOT NULL DEFAULT 15 CHECK (daily_new_limit_fr >= 0),
    daily_review_limit_en        INTEGER NOT NULL DEFAULT 0  CHECK (daily_review_limit_en >= 0),
    daily_review_limit_fr        INTEGER NOT NULL DEFAULT 0  CHECK (daily_review_limit_fr >= 0),

    -- Cách học & phát âm
    require_due_before_new       INTEGER NOT NULL DEFAULT 1  CHECK (require_due_before_new IN (0, 1)),
    requeue_mode                 TEXT NOT NULL DEFAULT 'end_of_session'
                                 CHECK (requeue_mode IN ('end_of_session', 'before_new_cards')),
    day_reset_hour               INTEGER NOT NULL DEFAULT 4  CHECK (day_reset_hour BETWEEN 0 AND 23),
    tts_rate                     REAL NOT NULL DEFAULT 1.0   CHECK (tts_rate BETWEEN 0.5 AND 1.5),

    -- Cấu hình đồng bộ qua thư mục cá nhân (VD: Google Drive Desktop)
    sync_folder_path             TEXT NULL,
    auto_sync_enabled            INTEGER NOT NULL DEFAULT 0  CHECK (auto_sync_enabled IN (0, 1)),
    auto_sync_interval_minutes   INTEGER NOT NULL DEFAULT 30 CHECK (auto_sync_interval_minutes BETWEEN 5 AND 180),
    last_synced_revision         INTEGER NOT NULL DEFAULT 0,
    last_synced_at               TEXT NULL,
    has_pending_changes          INTEGER NOT NULL DEFAULT 0  CHECK (has_pending_changes IN (0, 1)),

    -- Field-level LWW timestamps cho từng khóa cài đặt (JSON object: { key: ISOString })
    settings_updated_at_json     TEXT NOT NULL DEFAULT '{}',
    updated_at                   TEXT NOT NULL
);
```

- Khi khởi tạo DB: nếu chưa có dòng `id = 1`, tự động `INSERT` với `profile_id = crypto.randomUUID()`, `device_id = crypto.randomUUID()`, `settings_updated_at_json = '{}'`, `updated_at = nowIso`.

### 2.2. Migration an toàn các cột sync-ready trên bảng hiện có

- **Bảng `sentences`:** thêm nếu chưa tồn tại:
  - `sync_uid TEXT NULL` (backfill UUID ổn định cho toàn bộ dòng cũ + unique index `idx_sentences_sync_uid` khi `sync_uid IS NOT NULL`)
  - `content_updated_at TEXT NULL` (backfill bằng `created_at` — **tách riêng khỏi `last_reviewed_at`** để việc ôn tập không ghi đè việc sửa nội dung câu)
  - `deleted_at TEXT NULL` (hỗ trợ xóa mềm / soft-delete khi merge giữa các thiết bị)
- **Bảng `review_logs`:** thêm nếu chưa tồn tại:
  - `log_uid TEXT NULL` (backfill UUID cho dòng cũ + unique index `idx_review_logs_uid` khi `log_uid IS NOT NULL`)
  - `device_id TEXT NULL` (backfill bằng `device_id` của `app_settings`)

---

## 3. Nghiệp Vụ Giới Hạn Câu Mới Theo Ngày & Hàng Đợi Ôn Tập

Sửa trong `src/server/repositories/sentence.repo.ts` (`getStudyQueue`, `getLanguageStats`, `recordReview`):

1. **Tính mốc đầu ngày học (`getStudyDayStartIso(now, dayResetHour)`):**
   - Ví dụ `day_reset_hour = 4` (4h sáng theo giờ local của máy).
   - Nếu giờ hiện tại `< 4h`, mốc đầu ngày học là `04:00` của ngày hôm trước.
   - Nếu giờ hiện tại `>= 4h`, mốc đầu ngày học là `04:00` của ngày hôm nay.
2. **Đếm số câu mới đã học trong ngày (`learnedNewToday`):**
   - Truy vấn `review_logs` join `sentences` (lọc `lang`, `deleted_at IS NULL`).
   - Đếm số `sentence_id` có **`MIN(reviewed_at)`** nằm trong khoảng `>= studyDayStartIso`.
3. **Tính hạn mức câu mới còn lại:**
   - Nếu `dailyNewLimit === 0` (Không giới hạn) → không cắt hạn mức ngày (có thể cap an toàn theo batch lớn như `200` nếu cần).
   - Ngược lại: `remainingNew = Math.max(0, dailyNewLimit - learnedNewToday)`.
   - Khi `remainingNew === 0`, hàng đợi **chỉ trả về các câu đến hạn**, dù người dùng tải lại trang hay bấm "Kiểm tra lại hàng đợi".
4. **Giới hạn câu ôn tập (`dailyReviewLimit`):**
   - Nếu `> 0`, giới hạn `dueCandidates` theo số câu ôn còn lại trong ngày (tính các `sentence_id` khác nhau đã review trong ngày). Nếu `= 0` thì không giới hạn.
5. **Bỏ qua câu đã xóa mềm (`deleted_at IS NULL`)** trong mọi truy vấn `getStudyQueue`, `getLanguageStats`, `listSentences`.
6. **Xử lý `requeue_mode` trong `StudySession.tsx`:**
   - `'end_of_session'` (hành vi cũ): đẩy câu/cặp chấm `1` xuống cuối mảng `queue`.
   - `'before_new_cards'`: chèn câu/cặp đến hạn bị chấm `1` vào **ngay trước câu mới đầu tiên** còn lại trong `queue` (nếu đã qua hết câu ôn thì đẩy xuống cuối buổi).
7. **Tích hợp `tts_rate`:**
   - Truyền tốc độ đọc từ `app_settings.tts_rate` vào `src/client/lib/tts.ts` (`utterance.rate = ttsRate`).
8. **Đánh dấu `has_pending_changes = 1`:**
   - Bất kỳ thao tác nào làm thay đổi cài đặt, thêm/sửa/xóa câu, hoặc ghi nhận kết quả ôn tập (`recordReview`) đều cập nhật `has_pending_changes = 1` trên `app_settings`.

---

## 4. Định Dạng Gói Backup / Sync & Thuật Toán Merge Chống Xung Đột

### 4.1. Hai file trên thư mục Sync

1. **`sync-meta.json`** *(siêu nhẹ, dùng để kiểm tra nhanh có bản mới không)*:
```json
{
  "schemaVersion": 1,
  "profileId": "...",
  "revision": 3,
  "updatedAt": "2026-12-19T15:30:00.000Z",
  "deviceId": "...",
  "deviceName": "Laptop-Windows",
  "contentHash": "sha256..."
}
```

2. **`sync-data.json`** *(gói dữ liệu đầy đủ, dùng chung cho Export/Import thủ công và Sync tự động)*:
```json
{
  "schemaVersion": 1,
  "exportedAt": "2026-12-19T15:30:00.000Z",
  "profileId": "...",
  "deviceId": "...",
  "deviceName": "Laptop-Windows",
  "settings": { "...": "các trường cài đặt + settingsUpdatedAt map" },
  "vocabItems": [ "...": "..." ],
  "sentences": [ "...": "kèm syncUid, phrases, contentUpdatedAt, deletedAt, SRS snapshot" ],
  "reviewLogs": [ "...": "kèm logUid, sentenceSyncUid, reviewedAt, grade, hintsUsedCount, wrongWords, durationMs, deviceId" ]
}
```

### 4.2. Thuật toán Merge (`src/server/services/sync-merge.ts`)

Chạy trong **1 Transaction SQLite** duy nhất:

1. **`app_settings` (Field-level LWW):**
   - Duyệt từng key cài đặt cho phép đồng bộ (`displayName`, `defaultLang`, `studyGoalNote`, `dailyNewLimitEn`, `dailyNewLimitFr`, `dailyReviewLimitEn`, `dailyReviewLimitFr`, `requireDueBeforeNew`, `requeueMode`, `dayResetHour`, `ttsRate`).
   - So sánh timestamp `remote.settingsUpdatedAt[key]` vs `local.settingsUpdatedAt[key]` → bên nào mới hơn thì cập nhật key đó.
   - **Không đồng bộ ghi đè** các trường riêng của từng máy như `device_id`, `device_name`, `sync_folder_path`, `auto_sync_enabled`.
2. **`sentences` (so khớp theo `sync_uid`, fallback `external_id` + `lang` + `sentence_role` hoặc `target_dedup_key`):**
   - Nếu câu chỉ có ở remote → `INSERT` kèm phrases & vocab.
   - Nếu câu có ở cả hai:
     - *Nội dung câu* (`vi_text`, `target_text`, `phrases`, `note`): so sánh `content_updated_at` → bản mới hơn thắng.
     - *Xóa mềm* (`deleted_at`): nếu 1 bên có `deleted_at` mới hơn `content_updated_at` của bên kia → cập nhật `deleted_at`.
3. **`review_logs` (Append-only Set Union):**
   - Gộp toàn bộ log chưa trùng `log_uid`. Không bao giờ xóa hoặc mất lượt ôn từ bất kỳ thiết bị nào.
4. **Điểm SRS / Trạng thái thẻ (`status`, `memory_level`, `repetition_count`, `interval_days`, `ease_factor`, `lapse_count`, `last_reviewed_at`, `next_review_at`):**
   - Với câu nào có log mới đến từ **cả local lẫn remote** (xung đột học song song 2 máy):
     - Sắp xếp toàn bộ `review_logs` của câu đó theo `reviewed_at ASC, log_uid ASC`.
     - Chạy lại hàm thuần `calculateNextSrsState` từ `createInitialSrsState(createdAt)` để ra trạng thái cuối cùng **tất định (deterministic)** và giống hệt nhau trên mọi máy.
   - Với câu chỉ 1 bên có log mới → áp dụng trạng thái của bên có `last_reviewed_at` mới hơn (tiết kiệm tính toán).
   - Sau khi cập nhật SRS, đồng bộ lại `next_review_at = MIN(next_review_at)` cho các cặp Hỏi–Đáp (`pair_group_id`).

### 4.3. Kiến trúc `SyncStorage` Adapter (`src/server/services/sync-storage.ts`)

```ts
export interface SyncMeta {
  schemaVersion: number;
  profileId: string;
  revision: number;
  updatedAt: string;
  deviceId: string;
  deviceName: string;
  contentHash: string;
}

export interface SyncStorageAdapter {
  readMeta(): Promise<SyncMeta | null>;
  readData(): Promise<SyncBackupPayload | null>;
  write(meta: SyncMeta, data: SyncBackupPayload): Promise<void>;
}
```

- **Triển khai ngay:** `LocalFolderSyncAdapter` đọc/ghi an toàn (ghi ra file tạm `.tmp` rồi `rename` atomically để tránh file dở khi Google Drive Desktop đang đồng bộ) vào thư mục `sync_folder_path`.
- **Mở rộng tương lai (Android / Web):** thêm `GoogleDriveOAuthAdapter` (`drive.appdata` scope) triển khai cùng interface `SyncStorageAdapter` — **không phải sửa thuật toán merge hay UI**.

---

## 5. REST API Cần Bổ Sung

| Method | Endpoint | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/settings` | Trả về `app_settings` + tiến độ học hôm nay (`todayProgress: { en, fr }`) |
| `PUT` | `/api/settings` | Cập nhật & validate cài đặt, cập nhật `settings_updated_at_json` cho từng field thực sự thay đổi |
| `GET` | `/api/sync/export` | Tải xuống file `backup-apphocngoaingu-YYYY-MM-DD.json` |
| `POST` | `/api/sync/import` | Nhập gói Backup `.json` với `mode: 'merge' \| 'replace'` (validate `schemaVersion`, giới hạn kích thước <= 20MB) |
| `GET` | `/api/sync/status` | Kiểm tra nhanh trạng thái đồng bộ & `sync-meta.json` trên thư mục Sync (timeout ngắn) |
| `POST` | `/api/sync/pull` | Đọc `sync-data.json` từ thư mục Sync & Merge vào DB local |
| `POST` | `/api/sync/push` | Optimistic lock: kiểm tra lại `sync-meta.json` (nếu `remote.revision > local.lastSyncedRevision` thì Pull+Merge trước) → tăng `revision + 1` → ghi `sync-data.json` & `sync-meta.json` |

---

## 6. Giao Diện Người Dùng (UI)

1. **Header (`src/client/App.tsx`):**
   - Thêm tab/nút **`Cài đặt`** (icon bánh răng `Settings`).
   - Thêm **chỉ báo trạng thái sync nhỏ gọn** khi bật `autoSyncEnabled` (`Đã đồng bộ` / `Đang đồng bộ...` / `Offline — dùng bản trên máy`).
2. **Trang `SettingsView` (`src/client/components/SettingsView.tsx`):**
   - *Khối 1 — Hồ sơ trên máy:* Tên hiển thị, ngôn ngữ mặc định khi mở app (`en`/`fr`), mục tiêu học ngắn, tên thiết bị.
   - *Khối 2 — Giới hạn học hàng ngày:*
     - Chọn nhanh số câu mới/ngày cho **Tiếng Anh (EN)** và **Tiếng Pháp (FR)**: các nút **`10` / `15` / `20` / `25` / `Không giới hạn`**.
     - Thanh tiến độ hôm nay: *"Hôm nay đã học X / Y câu mới"*.
     - Giờ reset ngày mới (`0–23`, mặc định `4h` sáng).
   - *Khối 3 — Cách học & Phát âm:*
     - Bật/tắt ưu tiên câu đến hạn trước câu mới (`requireDueBeforeNew`).
     - Chế độ xếp lại câu chưa thuộc (`end_of_session` / `before_new_cards`).
     - Thanh trượt tốc độ đọc TTS (`0.5x – 1.5x`) kèm nút nghe thử.
   - *Khối 4 — Sao lưu & Đồng bộ (Local-first):*
     - Nút **Xuất Backup `.json`** & **Nhập Backup `.json`** (có chọn chế độ `Gộp dữ liệu (Merge)` hoặc `Khôi phục toàn bộ (Replace)`).
     - Ô cấu hình **Thư mục Sync** (ví dụ `G:\My Drive\AppHocNgoaiNguSync`), công tắc **Tự động đồng bộ ngầm** (chu kỳ mặc định `30` phút), nút **Đồng bộ ngay**.
3. **Đồng bộ ngầm (Background Sync) không chặn học:**
   - Khi mở app: nạp dữ liệu & học **ngay từ DB local**, không chờ sync.
   - Song song gọi kiểm tra `GET /api/sync/status` (timeout ngắn). Nếu có bản mới → tự gọi `pull` ở nền và hiện thông báo nhỏ *"Đã đồng bộ cập nhật mới từ Cloud · [Làm mới hàng đợi]"* — **không ghi đè thẻ đang gõ dở**.
   - Định kỳ mỗi `autoSyncIntervalMinutes` (nếu `hasPendingChanges = true`) và khi ẩn/đóng tab (`visibilitychange` / `beforeunload` dùng `navigator.sendBeacon` hoặc fetch `keepalive`), tự đẩy thay đổi lên thư mục Sync.

---

## 7. Danh Sách Kiểm Thử Bắt Buộc Trước Khi Hoàn Thành

1. **Unit Tests:**
   - Tính mốc đầu ngày học (`day_reset_hour = 4`) cho các mốc trước 4h sáng và sau 4h sáng.
   - `getStudyQueue` tôn trọng `daily_new_limit_en/fr` dựa trên `review_logs` và không bị reset khi gọi lại trong cùng ngày.
   - Thuật toán Merge: Union `review_logs` không trùng `log_uid`; replay `calculateNextSrsState` khi 2 máy cùng ôn 1 câu ra kết quả giống nhau; field-level LWW trên `app_settings`; soft-delete không hồi sinh câu đã xóa.
2. **API / Integration Tests:**
   - `GET/PUT /api/settings` validate & lưu đúng `settings_updated_at_json`.
   - `GET /api/sync/export` → `POST /api/sync/import` (`replace` & `merge`).
   - `LocalFolderSyncAdapter` đọc/ghi `sync-meta.json` và `sync-data.json` trên thư mục tạm + optimistic lock khi `remote.revision > local.lastSyncedRevision`.
3. **Build & Test toàn bộ dự án:**
   - Chạy `npm test` và `npm run build` đều PASS 100%, không làm vỡ các test cũ.

---

## 8. Prompt Chi Tiết Để Paste Vào Antigravity IDE

> Copy toàn bộ nội dung trong khung dưới đây và dán vào cuộc trò chuyện mới trên Antigravity IDE (trên nhánh `feature-DongBoCaNhanHoa-v1`):

```text
Hãy triển khai đầy đủ tính năng "Cá nhân hóa cài đặt & Đồng bộ Local-First" trên nhánh hiện tại `feature-DongBoCaNhanHoa-v1`, tuân thủ nghiêm ngặt `AGENTS.md` và đặc tả chi tiết trong file `huongDanAgentFeature-DongBoCaNhanHoa.md`.

### Các yêu cầu bắt buộc:
1. Đọc kỹ `AGENTS.md` và `huongDanAgentFeature-DongBoCaNhanHoa.md` trước khi bắt đầu.
2. Giữ nguyên Tech Stack tối giản: Node.js `node:sqlite` (`DatabaseSync`, `journal_mode = DELETE`), Hono, React/Vite/TailwindCSS. Tuyệt đối KHÔNG cài thêm thư viện cần C++ compiler.
3. KHÔNG làm hệ thống đăng nhập/mật khẩu/users trên server. Dùng mô hình Local-First: 1 bảng `app_settings` duy nhất (`id = 1`) + các cột sync-ready (`sync_uid`, `content_updated_at`, `deleted_at` trên `sentences`; `log_uid`, `device_id` trên `review_logs`) có migration idempotent an toàn cho `data/learning.db` cũ.
4. Triển khai giới hạn câu mới theo ngày tách riêng EN và FR (UI cho chọn nhanh: `10` / `15` / `20` / `25` / `Không giới hạn (0)`), tính từ `review_logs` theo `day_reset_hour` (mặc định `4`h sáng), kèm `requeue_mode` (`end_of_session` / `before_new_cards`) và áp dụng `tts_rate` vào `src/client/lib/tts.ts`.
5. Xây dựng gói Backup/Sync JSON chuẩn (`schemaVersion: 1`, `sync-meta.json` & `sync-data.json`), thuật toán Merge chống xung đột (Union append-only `review_logs` theo `log_uid`, Replay hàm thuần `calculateNextSrsState` khi 2 máy cùng có log mới, field-level LWW cho `app_settings`, tách `content_updated_at` cho nội dung câu, soft-delete `deleted_at`).
6. Thiết kế `SyncStorageAdapter` interface và triển khai `LocalFolderSyncAdapter` (ghi atomic qua file `.tmp` rồi rename) để hỗ trợ đồng bộ qua thư mục Google Drive Desktop cá nhân (Private), dễ mở rộng sang Google Drive OAuth (`drive.appdata`) sau này.
7. Thêm các API `/api/settings`, `/api/sync/export`, `/api/sync/import`, `/api/sync/status`, `/api/sync/pull`, `/api/sync/push` (có optimistic lock kiểm tra `revision`).
8. Xây dựng `SettingsView` trong `src/client/components/SettingsView.tsx`, thêm nút Cài đặt & chỉ báo đồng bộ nhẹ trên Header (`src/client/App.tsx`), tích hợp đồng bộ ngầm (Background Sync) không chặn người dùng vào học ngay và không ghi đè thẻ đang gõ dở.
9. Lưu ý: Trên nhánh hiện tại đang có 2 file đã chỉnh sửa sẵn (`src/shared/tokenizer.ts` và `tests/core-logic.test.ts`), hãy giữ nguyên chúng và không làm mất các thay đổi đó.
10. Viết đầy đủ unit test & integration test cho: giới hạn câu mới theo ngày, `day_reset_hour`, merge chống xung đột, export/import backup, và `LocalFolderSyncAdapter`. Cuối cùng chạy toàn bộ test + `npm run build` để xác nhận pass 100%, rồi báo cáo tóm tắt các file đã tạo/sửa và kết quả kiểm thử.
```
