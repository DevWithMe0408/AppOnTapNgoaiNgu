# 07. Thiết Kế & Kế Hoạch Thực Thi: Nhãn Trạng Thái Thẻ Học, Phiên Bản Android (Galaxy A56) & Đồng Bộ Google Drive `drive.appdata`

> **Mốc nền tảng (Baseline):** Nhánh `feature-DongBoCaNhanHoa-v1` (commit `1abcdff`, PASS `29/29` tests).  
> **Nhánh triển khai đề xuất:** `feature-UiCardBadge-Android-v1`  
> **Mục tiêu:**
> 1. Nâng cấp giao diện ôn tập hiển thị rõ **4 trạng thái thẻ học** (`Thẻ mới` / `Ôn bài cũ` / `Ôn củng cố` / `Làm lại cuối buổi`) + **Bộ đếm số thẻ còn lại trên thanh tiến độ**, kết hợp hoàn thiện 3 chi tiết nhỏ trong luồng xếp hàng đợi học tập.
> 2. Chuyển thể ứng dụng sang **Mobile Android (`.apk` chạy 100% Offline trên Samsung Galaxy A56)** bằng **Capacitor + Local SQLite đồng bộ trên máy + Native Android TTS**, tự động đóng gói `.apk` qua **GitHub Actions** (không cần cài Android Studio nặng máy).
> 3. Thống nhất cơ chế đồng bộ đa thiết bị (**Windows Desktop ↔ Samsung Galaxy A56**) qua **Google Drive API (`drive.appdata`, nén Gzip)**, vẫn giữ nguyên `LocalFolderSyncAdapter` và Xuất/Nhập `.json` hiện có, đảm bảo **Zero-Regression (0 ảnh hưởng tới 14 tính năng & 29 bài test hiện hữu của bản Windows)**.

---

## 1. Sáu Quyết Định Kiến Trúc Đã Chốt

| # | Hạng mục | Quyết định chính thức |
| :---: | :--- | :--- |
| **1** | **Giao diện nhãn trạng thái thẻ** | Hiển thị **đầy đủ 4 nhãn** trên đầu thẻ (`🌱 Thẻ mới` · `🔄 Ôn bài cũ` · `🟠 Ôn củng cố` · `🔁 Làm lại cuối buổi`) + **Bộ đếm 3 nhóm còn lại** trên thanh tiến độ phiên học. |
| **2** | **Tinh chỉnh luồng hàng đợi hiện tại** | Hoàn thiện luôn 3 điểm: ① Nối `requireDueBeforeNew` vào `getStudyQueue`; ② Chỉ chèn `before_new_cards` cho bài ôn cũ bị quên (thẻ mới bị quên đẩy xuống cuối buổi); ③ Hiển thị rõ số thẻ thực học hôm nay theo hạn mức ngày trên Trang chủ (`LanguageSelector`). |
| **3** | **Công nghệ Android (Galaxy A56)** | **Capacitor (`@capacitor/android`)** + **On-device SQLite đồng bộ (`sql.js` WASM + `@capacitor/filesystem` atomic write)** + **Native Android TTS (`@capacitor-community/text-to-speech`)** dùng chung 1 codebase React 19 / TypeScript duy nhất. |
| **4** | **Phương thức xuất file `.apk`** | Tự động biên dịch & ký `.apk` trên Cloud qua **GitHub Actions Workflow** (tải thẳng Artifact `.apk` về Galaxy A56 cài đặt, không tốn ~6–8 GB cài Android SDK trên Laptop). |
| **5** | **Đồng bộ Windows PC ↔ Android** | Thống nhất dùng chung **Google Drive `drive.appdata`** (`GoogleDriveAppDataAdapter`, nén Gzip, lưu OAuth token tách biệt ngoài thư mục OneDrive); giữ nguyên `LocalFolderSyncAdapter` & Xuất/Nhập `.json` làm tùy chọn song song. |
| **6** | **Kỷ luật Git & Kiểm thử** | Tách nhánh mới từ commit sạch `1abcdff`, đi tuần tự từ **Phase 1 → Phase 6**, cập nhật bảng tiến độ và đảm bảo **toàn bộ 29 bài test cũ + các bài test mới đều PASS 100%** sau mỗi Phase. |

---

## 2. Bảng Theo Dõi Tiến Độ Thực Thi (Agent Bắt Buộc Cập Nhật Sau Mỗi Phase)

| Phase | Hạng mục triển khai | Trạng thái | Ghi chú kiểm chứng (Test / Build) |
| :--- | :--- | :---: | :--- |
| **Phase 1** | UI 4 nhãn trạng thái thẻ + Bộ đếm thanh tiến độ + 3 tinh chỉnh hàng đợi học | `✅ Done` | PASS 31/31 tests (`tsc --noEmit` 0 lỗi) |
| **Phase 2** | Tách `SqlDatabasePort` đồng bộ & `AndroidLocalDbEngine` (`sql.js` + Filesystem) | `✅ Done` | PASS 32/32 tests (`sql-parity.test.ts` 100% khớp) |
| **Phase 3** | Đồng bộ chung Google Drive `drive.appdata` (OAuth PKCE/Android + Gzip + Dedup) | `✅ Done` | PASS 36/36 tests (`gdrive-appdata.test.ts`), token ngoài OneDrive |
| **Phase 4** | Tối ưu UX Mobile Galaxy A56 (Compact Viewport, Chống bẫy Telex, Touch, Native TTS) | `✅ Done` | PASS 36/36 tests (No-TTS check xanh), `tsc` & `vite build` |
| **Phase 5** | Cấu hình Capacitor Android & GitHub Actions tự động build `.apk` có chữ ký cố định | `✅ Done` | `capacitor.config.ts`, `android/`, CI `.github/workflows/build-android-apk.yml` |
| **Phase 6** | Kiểm thử hồi quy toàn diện (Desktop + Android Adapter) & Hướng dẫn cài Galaxy A56 | `✅ Done` | PASS 36/36 tests, `tsc --noEmit`, `vite build`, `docs/08` hoàn tất |

---

## 3. Các Chốt Chặn Bảo Vệ Tính Năng Hiện Có (Zero-Regression Guardrails)

1. **Giữ nguyên 8 quy tắc bất biến trong `AGENTS.md`:** Bản Windows tiếp tục chạy `node:sqlite` (`DatabaseSync`, `journal_mode = DELETE`) + Hono + Microsoft Edge `--app` mode + Auto-backup 7 bản `.db`.
2. **Không vi phạm bài test tĩnh kiểm tra TTS (`tests/e2e-acceptance.test.ts`):**
   - Tuyệt đối **KHÔNG** viết hoặc import các chuỗi `speechSynthesis`, `speakFullSentence`, `speakClickedWord`, `lib/tts` bên trong `src/client/components/MaskedWordGrid.tsx` và `src/client/components/StudySession.tsx` (kể cả trong comment!).
   - Mọi logic rẽ nhánh `Web Speech API` (Windows) vs `Capacitor Native TTS` (Android) gói kín 100% trong `src/client/lib/tts.ts`, giữ nguyên hàm lọc hậu tố `prêt(e) -> prêt`.
3. **Không chuyển `src/server/` sang `async/await`:**
   - Giữ nguyên chữ ký đồng bộ của `src/server/repositories/*`, `importer.service.ts`, `sync-merge.ts` và `cli-sync.ts` để skill `add-study-sentences` (`npm run import:sync`) và toàn bộ 29 bài test hiện tại hoạt động nguyên vẹn 100%.
4. **Bảo vệ luồng khởi chạy Windows (`Start-App.bat` & Heartbeat):**
   - Lệnh `npm run build` mặc định vẫn xuất ra `dist/client/index.html`.
   - `startDesktopHeartbeat()` chỉ kích hoạt khi chạy ở chế độ Web/Desktop (`!isNativeMobilePlatform()`), tuyệt đối không bắn ping lỗi `127.0.0.1:3847` khi chạy trong APK trên Galaxy A56.
5. **Bảo mật OAuth Token trên OneDrive:**
   - Tuyệt đối **KHÔNG** lưu `access_token` / `refresh_token` của Google vào bảng `app_settings` trong `data/learning.db` hay trong gói `sync-data.json`.
   - Trên Windows: lưu tại `%LOCALAPPDATA%\AppHocNgoaiNgu\google-oauth.json` (nằm ngoài thư mục OneDrive và ngoài Git).
   - Trên Android: lưu qua Google Auth SDK / vùng lưu trữ bảo mật riêng của ứng dụng Android.

---

## 4. Đặc Tả Chi Tiết Từng Phase Triển Khai

### Phase 1: UI 4 Nhãn Trạng Thái Thẻ + Bộ Đếm Thanh Tiến Độ & 3 Tinh Chỉnh Học Tập

- [x] **1.1. Theo dõi trạng thái thẻ trong phiên học (`src/client/components/StudySession.tsx`):**
  - Lưu `initialNewCardIdsRef` (tập ID các thẻ có `status === 'new'` lúc vừa tải hàng đợi đầu phiên) và state `requeuedCardIds: Set<number>` (các thẻ vừa bị chấm `grade === 1` đẩy lại trong phiên, bao gồm cả 2 thẻ `[Câu hỏi, Câu trả lời]` nếu thuộc cặp `pairGroupId`).
  - Xác định kiểu trạng thái hiển thị `CardStudyStage` cho từng thẻ:
    1. `'REQUEUED'`: `requeuedCardIds.has(card.id)` → Nhãn **`🔁 Làm lại cuối buổi`** (tông `rose`).
    2. `'NEW'`: `card.status === 'new'` → Nhãn **`🌱 Thẻ mới · Học lần đầu`** (tông `sky`).
    3. `'LEARNING'`: `card.status === 'learning'` (từ phiên/ngày trước) → Nhãn **`🟠 Ôn củng cố · Từng quên`** (tông `amber`).
    4. `'REVIEW'`: `card.status === 'review'` → Nhãn **`🔄 Ôn bài cũ · Chu kỳ ${Math.max(1, Math.round(card.intervalDays))} ngày`** (tông `violet`).
- [x] **1.2. Hiển thị Badge trên đầu thẻ & Bộ đếm còn lại trên thanh tiến độ:**
  - Truyền `studyStage` xuống `VietnamesePrompt.tsx` để hiển thị pill badge rõ ràng cạnh `Level X/7` và `RoleBadge` (tự động đúng cho cả cặp Q&A có Câu hỏi cũ + Câu trả lời mới).
  - Trên thanh tiến độ của `StudySession.tsx` (cạnh `Thẻ X / Y`), hiển thị gọn 3 con số đếm các thẻ từ `currentIndex` đến hết `queue`:
    - `🔄 Ôn cũ: <số thẻ REVIEW + LEARNING chưa requeue>`
    - `🌱 Mới: <số thẻ NEW>`
    - `🔁 Làm lại: <số thẻ REQUEUED>` (chỉ hiện khi `> 0` hoặc hiện gọn `0`).
- [x] **1.3. Hoàn thiện 3 chi tiết nhỏ trong luồng học tập:**
  1. **`requireDueBeforeNew` (`src/server/repositories/sentence.repo.ts`):** Trong `getStudyQueue`, nếu `settings.requireDueBeforeNew` là `true` thì ghép `[...dueCandidates, ...newCandidates]`, nếu `false` thì ghép `[...newCandidates, ...dueCandidates]`.
  2. **`before_new_cards` cho thẻ mới (`src/client/components/StudySession.tsx`):** Khi `requeueMode === 'before_new_cards'`, chỉ chèn vào trước thẻ `new` đầu tiên nếu thẻ/cặp vừa quên vốn là **thẻ ôn cũ** (`!wasOriginallyNew`); nếu bản thân thẻ vừa quên là **thẻ mới học lần đầu**, luôn đẩy xuống cuối mảng `queue` để tránh bắt gõ lại ngay lập tức ở thẻ kế tiếp.
  3. **Hiển thị rõ hạn mức hôm nay trên Trang chủ (`src/client/components/LanguageSelector.tsx` & `App.tsx`):** Giữ nguyên API `/api/stats` (không làm gãy test cũ), truyền thêm `todayProgress` xuống `LanguageSelector` để nút **"Vào ôn tập ngay"** và phần tóm tắt hiển thị đúng số thẻ khả dụng trong ngày hôm nay (`dueCount + min(newCount, remainingNew)`), kèm chú thích nhỏ tổng kho câu mới.
- [x] **1.4. Unit Tests Phase 1:** Viết test kiểm tra `requireDueBeforeNew = true / false` trong `tests/settings-and-sync.test.ts` và hàm phân loại `CardStudyStage` / bộ đếm hàng đợi.

---

### Phase 2: Tách Tầng `SqlDatabasePort` Đồng Bộ & Động Cơ SQLite Cục Bộ Cho Android

- [x] **2.1. Định nghĩa `SqlDatabasePort` dùng chung (`src/shared/sql-port.ts`):**
  - Chuẩn hóa interface đồng bộ tối giản tương thích tự nhiên 100% với `DatabaseSync` của `node:sqlite` (`exec`, `prepare(sql) -> { get, all, run }`).
  - Tách phần DDL + Migration + Repositories + `sync-merge` dùng `globalThis.crypto.randomUUID()` để chạy được trên cả Node.js 22+ và Browser/Android WebView mà **không sửa đổi hành vi hay kiểu trả về của `src/server/*`**.
- [x] **2.2. Xây dựng `ClientSqliteEngine` cho Android (`sql.js` WASM + `@capacitor/filesystem`):**
  - Khi chạy trên Android Capacitor: đọc file nhị phân `learning.db` từ `Directory.Data` (nếu chưa có thì khởi tạo DB mới, chạy `SCHEMA_DDL` + `runMigrations`, đặt `device_name = 'Galaxy-A56'`).
  - Sau mỗi transaction ghi (`recordReview`, `createSentences`, `updateSentenceContent`, `deleteSentence`, `commitImportRows`, `updateSettings`, `mergeBackupIntoDb`), xuất `Uint8Array` và ghi nguyên tử (ghi `.tmp` rồi rename/overwrite an toàn) xuống `Directory.Data`.
- [x] **2.3. Tầng điều phối `PlatformApiAdapter` (`src/client/lib/api.ts` & `platform.ts`):**
  - Nhận diện chính xác môi trường `isNativeAndroid()` (qua `Capacitor.isNativePlatform()`).
  - Nếu là Desktop/Web: giữ nguyên 100% lời gọi `fetch('/api/...')` và `startDesktopHeartbeat()`.
  - Nếu là Android APK: định tuyến toàn bộ các phương thức của `api` (`getStats`, `getStudyQueue`, `submitReview`, `listSentences`, `createSentence`, `updateSentence`, `attachAnswer`, `deleteSentence`, `previewImport`, `commitImport`, `getSettings`, `updateSettings`, `exportBackup`, `importBackup`, `getSyncStatus`, `pullSync`, `pushSync`) thẳng vào `ClientSqliteEngine` cục bộ trên máy.
- [x] **2.4. Kiểm thử tương đương (Parity Tests) Phase 2:** Chạy cùng một kịch bản học tập, cặp Q&A và `mergeBackupIntoDb` giữa `node:sqlite` và `sql.js` để xác nhận kết quả khớp nhau 100%.

---

### Phase 3: Thống Nhất Đồng Bộ Qua Google Drive `drive.appdata` (Nén Gzip + Giữ `LocalFolderSync`)

- [x] **3.1. Mở rộng cấu hình `app_settings` an toàn (Idempotent Migration):**
  - Thêm cột `sync_provider TEXT NOT NULL DEFAULT 'none'` (`'none' | 'local_folder' | 'google_drive_appdata'`) — nếu máy cũ đã có `sync_folder_path IS NOT NULL` thì tự động backfill `sync_provider = 'local_folder'` để không ảnh hưởng cấu hình cũ.
  - Thêm cột `google_account_email TEXT NULL` (chỉ để hiển thị trạng thái kết nối cục bộ, nằm trong danh sách `isLocalOnlySettingField` không ghi đè chéo thiết bị).
- [x] **3.2. Triển khai `GoogleDriveAppDataAdapter` (`spaces=appDataFolder`):**
  - Thực thi đúng interface `SyncStorageAdapter` (`readMeta`, `readData`, `write`).
  - **Chống trùng tên file trên Drive API:** Luôn truy vấn `spaces=appDataFolder` với `trashed = false` và `orderBy = 'modifiedTime desc'`. Nếu có `> 1` file trùng tên, chọn bản có `revision` mới nhất và tự động gọi `DELETE` dọn các `fileId` thừa.
  - **Cập nhật nguyên tử & Optimistic Lock:** Dùng `PATCH /upload/drive/v3/files/{fileId}?uploadType=media` cho file đã tồn tại; luôn ghi dữ liệu chính (`sync-data.json.gz`) thành công 100% trước rồi mới ghi `sync-meta.json` sau.
  - **Nén Gzip tiết kiệm 85–90% băng thông 4G:** Nén payload bằng Gzip (`sync-data.json.gz`, dùng `node:zlib` trên Server hoặc `CompressionStream('gzip')` trên WebView) và tự động giải nén (hỗ trợ đọc ngược cả file `sync-data.json` không nén).
- [x] **3.3. Quản lý OAuth 2.0 cho cả Windows Desktop & Android APK:**
  - **Chung 1 Google Cloud Project** (đặt OAuth Consent Screen ở trạng thái **In Production** với non-sensitive scope `drive.appdata` + `email` để `refresh_token` không bị hết hạn 7 ngày).
  - **Trên Windows Desktop:** OAuth 2.0 Loopback PKCE (`Desktop app` Client ID), mở trình duyệt đăng nhập 1 lần, lưu token an toàn tại `%LOCALAPPDATA%\AppHocNgoaiNgu\google-oauth.json` (ngoài OneDrive & Git), tự động làm mới `access_token` bằng `refresh_token` trước khi gọi Drive API.
  - **Trên Android Galaxy A56:** Đăng nhập Google gốc trên Android (`Android` Client ID khớp `Package Name` + `SHA-1`), lấy access token cho scope `https://www.googleapis.com/auth/drive.appdata`.
- [x] **3.4. Giao diện Cài đặt Đồng bộ (`src/client/components/SettingsView.tsx`):**
  - Cho phép chọn nguồn đồng bộ: **Google Drive AppData (Đồng bộ PC ↔ Điện thoại)** hoặc **Thư mục trên máy (Local Folder — chỉ PC)**.
  - Hiển thị rõ: *Email đã kết nối, Revision hiện tại, Thiết bị đẩy lên gần nhất, Thời gian đồng bộ*, kèm nút **Đăng nhập / Ngắt kết nối Google**, **Đồng bộ ngay**, và **Tải bản sao từ Cloud (.json)**.
- [x] **3.5. Unit & Integration Tests Phase 3:** Mock Google Drive REST API v3 kiểm thử đầy đủ: khởi tạo lần đầu, `PATCH` cập nhật, nén/giải nén Gzip, tự dọn file trùng tên khi 2 máy khởi tạo song song, optimistic lock `pull-merge-before-push` và làm mới token.

---

### Phase 4: Tối Ưu Giao Diện Cảm Ứng, Bàn Phím & Native TTS Trên Samsung Galaxy A56

- [x] **4.1. Nâng cấp `src/client/lib/tts.ts` hỗ trợ Native Android TTS:**
  - Khi `isNativeAndroid()` là `true`, gọi `@capacitor-community/text-to-speech` (`TextToSpeech.speak({ text, lang: lang === 'fr' ? 'fr-FR' : 'en-US', rate })` và `TextToSpeech.stop()`).
  - Giữ nguyên 100% Web Speech API trên Windows Edge và giữ nguyên bộ chuẩn hóa `normalizeForSpeech` (`prêt(e) -> prêt`).
- [x] **4.2. Tối ưu bố cục Mobile Compact & Chống bẫy bàn phím Telex trên Android:**
  - Trên `MaskedWordGrid.tsx`: bổ sung `lang={lang}`, `inputMode="text"`, `enterKeyHint="done"`, `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}`; thêm dòng nhắc gọn trên mobile chuyển bàn phím sang `EN`/`FR` (tránh bộ gõ Telex biến `fais -> fái`, `par -> pả`).
  - Mở rộng vùng chạm cảm ứng cho icon con mắt `👁` trên màn hình cảm ứng và thêm nút chạm nhanh **`💡 Gợi ý từ đang gõ`** (chỉ hiện trên màn hình nhỏ `sm:hidden` thay cho `Ctrl + Space`).
  - Cho phép chạm (`onClick`) vào cụm highlight Tiếng Việt trên `VietnamesePrompt.tsx` để làm sáng khung cụm lớp 2 tương ứng trên màn hình cảm ứng.
  - Tinh chỉnh padding/khoảng cách dọc responsive (`< 640px`) và safe-area của Android 15 (One UI 7) để khi bàn phím ảo bật lên vẫn nhìn rõ cả Đề bài Tiếng Việt + Ô nhập + Dãy ô `*`.
  - Hỗ trợ xuất/chia sẻ file Backup `.json` trên Android qua `@capacitor/share` / `@capacitor/filesystem`.
  - Tích hợp vòng đời `@capacitor/app` (`appStateChange`): mở lại app tự kiểm tra bản mới ở nền (hiện banner *"Có cập nhật mới · [Làm mới hàng đợi]"*, không ghi đè thẻ đang gõ dở); chuyển sang nền tự đẩy thay đổi nếu `autoSyncEnabled && hasPendingChanges`.

---

### Phase 5: Đóng Gói Capacitor Android & GitHub Actions Tự Động Xuất `.apk`

- [x] **5.1. Cấu hình Capacitor & Dự án Android (`android/`):**
  - Cài đặt `@capacitor/core`, `@capacitor/cli`, `@capacitor/android`, `@capacitor/app`, `@capacitor/filesystem`, `@capacitor/share`, `@capacitor-community/text-to-speech` (và plugin Google Auth cho Android).
  - Cấu hình `capacitor.config.ts` (`appId: 'com.apphocngoaingu.app'`, `appName: 'AppHocNgoaiNgu'`, `webDir: 'dist/client'`), tạo bộ Adaptive Icon Android từ `iconApp.png`.
  - Đảm bảo `npm run build` vẫn giữ nguyên `dist/client/index.html` tương thích 100% với `Start-App.bat` trên Windows.
- [x] **5.2. Thiết lập GitHub Actions Build `.apk` Tự Động (`.github/workflows/build-android-apk.yml`):**
  - Tự động chạy trên Ubuntu runner (cài sẵn Node 22 + JDK 21 + Android SDK):
    1. Chạy `npm ci`, `npm test`, `npm run typecheck`, `npm run build` (chặn build `.apk` nếu có bất kỳ bài test nào lỗi!).
    2. Chạy `npx cap sync android` và `./gradlew assembleRelease` (hỗ trợ ký bằng Keystore cố định lưu trong GitHub Repository Secrets để giữ nguyên mã `SHA-1` cho Google OAuth, kèm fallback build bản debug/signed nếu chưa nạp secret).
    3. Upload file `AppHocNgoaiNgu.apk` lên mục **Actions Artifacts** (và tùy chọn gắn vào GitHub Releases khi đánh tag) để tải trực tiếp về Samsung Galaxy A56 cài đặt.

---

### Phase 6: Nghiệm Thu Toàn Diện & Tài Liệu Cài Đặt Lên Samsung Galaxy A56

- [x] **6.1. Kiểm thử nghiệm thu cuối cùng:**
  - Chạy `npm test` (toàn bộ 29 bài test cũ + toàn bộ bài test mới của Phase 1–5 đều xanh 100%).
  - Chạy `npm run typecheck` và `npm run build` không một cảnh báo lỗi.
  - Kiểm tra `npm run import:sync` và luồng Desktop Server + Heartbeat hoạt động nguyên vẹn 100%.
- [x] **6.2. Viết hướng dẫn vận hành ngắn gọn (`docs/08-huong-dan-cai-apk-va-google-drive-sync.md`):**
  - Hướng dẫn 5 phút trên Google Cloud Console: bật Google Drive API, chuyển OAuth sang *In Production* (không hết hạn 7 ngày), tạo Keystore cố định lấy mã `SHA-1`, tạo 2 OAuth Client ID (`Desktop` & `Android`) trong cùng 1 Project, cấu hình GitHub Secrets và cài đặt `.apk` lên Samsung Galaxy A56.

---

## 5. Prompt Chuẩn Để Paste Vào Antigravity IDE

> Copy toàn bộ nội dung trong khung dưới đây và dán vào một cuộc trò chuyện mới trên Antigravity IDE (gợi ý: có thể bật kèm `/goal` nếu muốn Agent tự chạy liền mạch đến khi hoàn tất cả 6 Phase):

```text
Hãy triển khai đầy đủ đợt nâng cấp "Nhãn Trạng Thái Thẻ Học, Phiên Bản Mobile Android (Samsung Galaxy A56) & Đồng Bộ Chung Qua Google Drive drive.appdata", tuân thủ nghiêm ngặt `AGENTS.md`, `docs/huongDanAgentFeature-DongBoCaNhanHoa.md` và đặc tả chi tiết trong `docs/07-thiet-ke-nang-cap-ui-va-mobile-android.md`.

### 1. Quy trình bắt buộc trước khi viết code:
- Đọc kỹ toàn bộ `AGENTS.md`, `docs/huongDanAgentFeature-DongBoCaNhanHoa.md` và `docs/07-thiet-ke-nang-cap-ui-va-mobile-android.md`.
- Kiểm tra `git status` trên nhánh `feature-DongBoCaNhanHoa-v1` hiện tại, sau đó tạo và chuyển sang nhánh làm việc mới `feature-UiCardBadge-Android-v1` (`git checkout -b feature-UiCardBadge-Android-v1`), giữ nguyên file `docs/07-thiet-ke-nang-cap-ui-va-mobile-android.md`.
- Lưu ý môi trường Windows PowerShell: luôn dùng `npm.cmd` (ví dụ `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build`) để không vướng ExecutionPolicy của `npm.ps1`, và tuyệt đối KHÔNG chạy test ghi đè vào file dữ liệu thật `data/learning.db` (luôn dùng `:memory:` hoặc thư mục tạm `os.tmpdir()`).

### 2. Năm chốt chặn Zero-Regression tuyệt đối không được vi phạm:
1. Bảo toàn 100% bản Windows Desktop: giữ nguyên `node:sqlite` (`DatabaseSync`, `PRAGMA journal_mode = DELETE`), Hono Server, Auto-backup 7 bản `.db`, lệnh CLI `npm run import:sync` (phục vụ skill `add-study-sentences`), `npm run build` vẫn xuất ra `dist/client/index.html` cho `Start-App.bat`, và `startDesktopHeartbeat()` chỉ kích hoạt khi không phải môi trường Native Mobile.
2. KHÔNG chuyển các hàm trong `src/server/*` sang `async/await`: giữ nguyên chữ ký đồng bộ để toàn bộ 29 bài test hiện tại trong `tests/` tiếp tục PASS 100% không phải sửa bài test cũ.
3. KHÔNG vi phạm bài test tĩnh kiểm tra TTS trong `tests/e2e-acceptance.test.ts`: tuyệt đối KHÔNG import hoặc viết các chuỗi `speechSynthesis`, `speakFullSentence`, `speakClickedWord`, `lib/tts` bên trong `src/client/components/MaskedWordGrid.tsx` và `src/client/components/StudySession.tsx` (kể cả trong comment!). Mọi rẽ nhánh giữa Edge Web Speech API (Windows) và Capacitor Native TTS (Android) phải gói kín 100% trong `src/client/lib/tts.ts` (giữ nguyên bộ lọc `prêt(e) -> prêt`).
4. Giữ nguyên bất biến 100% thuật toán chuẩn hóa & tách cụm trong `src/shared/tokenizer.ts`, `src/shared/phrase-parser.ts`, `src/shared/srs.ts` (bao gồm cả tính năng hiện chữ khớp theo vị trí `*onc` và hậu tố tùy chọn Tiếng Pháp `prêt(e)`, `un(e)`).
5. Bảo mật OAuth Token trên OneDrive: tuyệt đối KHÔNG lưu `access_token` hay `refresh_token` vào bảng SQLite `app_settings` hoặc gói `sync-data.json`. Trên Windows lưu tách biệt tại `%LOCALAPPDATA%\AppHocNgoaiNgu\google-oauth.json` (ngoài OneDrive & ngoài Git); trên Android lưu qua Google Auth / vùng lưu trữ bảo mật riêng của App Android.

### 3. Triển khai tuần tự 6 Phases (xong mỗi Phase bắt buộc chạy test kiểm chứng, tích `[x]` và cập nhật Bảng Tiến Độ trong `docs/07-thiet-ke-nang-cap-ui-va-mobile-android.md` rồi mới qua Phase kế tiếp):
- **Phase 1 (UI 4 Nhãn Trạng Thái Thẻ & 3 Tinh Chỉnh Học Tập):**
  - Hiển thị rõ 4 trạng thái thẻ trên `VietnamesePrompt.tsx`: `🌱 Thẻ mới · Học lần đầu` (`new`), `🔄 Ôn bài cũ · Chu kỳ X ngày` (`review`), `🟠 Ôn củng cố · Từng quên` (`learning` từ phiên trước), và `🔁 Làm lại cuối buổi` (thẻ/cặp Q&A bị chấm `1` requeue trong phiên).
  - Thêm bộ đếm 3 nhóm thẻ còn lại (`🔄 Ôn cũ` · `🌱 Mới` · `🔁 Làm lại`) trên thanh tiến độ `StudySession.tsx`.
  - Hoàn thiện 3 điểm nhỏ: ① nối `settings.requireDueBeforeNew` vào `getStudyQueue` (`src/server/repositories/sentence.repo.ts`); ② khi `requeueMode === 'before_new_cards'`, chỉ chèn trước thẻ mới đối với bài ôn cũ bị quên, còn thẻ mới vừa học lần đầu bị quên thì đẩy xuống cuối buổi; ③ truyền `todayProgress` xuống `LanguageSelector.tsx` để hiển thị rõ số thẻ thực học hôm nay theo hạn mức ngày (giữ nguyên dữ liệu trả về của `GET /api/stats`).
- **Phase 2 (Tách `SqlDatabasePort` Đồng Bộ & `ClientSqliteEngine` Cho Android):**
  - Chuẩn hóa interface đồng bộ `SqlDatabasePort` dùng chung cho cả `DatabaseSync` (`node:sqlite` trên Windows) và `sql.js` WASM + `@capacitor/filesystem` ghi nguyên tử xuống `Directory.Data` trên Android (`device_name = 'Galaxy-A56'`), dùng `globalThis.crypto.randomUUID()`.
  - Xây dựng `PlatformApiAdapter` trong `src/client/lib/api.ts`: trên Windows gọi HTTP `/api/...` như cũ; trên Android Capacitor chạy trực tiếp trên `ClientSqliteEngine` offline 100%. Viết Parity Test xác nhận kết quả giữa `node:sqlite` và `sql.js` khớp nhau 100%.
- **Phase 3 (Đồng Bộ Chung Google Drive `drive.appdata` + Nén Gzip):**
  - Migration idempotent bổ sung `sync_provider` (`'none' | 'local_folder' | 'google_drive_appdata'`, tự backfill `'local_folder'` nếu đã có `sync_folder_path`) và `google_account_email` (local-only).
  - Triển khai `GoogleDriveAppDataAdapter` (`spaces=appDataFolder`): chống trùng tên file (lấy bản `revision` cao nhất + tự `DELETE` dọn `fileId` thừa), cập nhật nguyên tử qua `PATCH /upload/drive/v3/files/{fileId}?uploadType=media`, nén Gzip (`sync-data.json.gz`, tương thích đọc ngược `.json` thường), luôn ghi `data` thành công 100% trước khi ghi `meta`, giữ optimistic lock `pull-merge-before-push`.
  - Tích hợp OAuth 2.0 Loopback PKCE cho Windows Desktop và Google Auth cho Android (chung 1 Google Cloud Project), cập nhật `SettingsView.tsx` cho phép chọn nguồn đồng bộ (`Google Drive AppData` / `Local Folder` / `Tắt`), xem trạng thái Cloud minh bạch, tải bản sao Cloud `.json`, và giữ nguyên Xuất/Nhập `.json` thủ công.
- **Phase 4 (Tối Ưu UX Mobile Samsung Galaxy A56 & Native TTS):**
  - Tích hợp `@capacitor-community/text-to-speech` vào `src/client/lib/tts.ts`.
  - Tối ưu Mobile Compact Study Viewport cho màn hình 6.7" khi bật bàn phím ảo: gắn thuộc tính chống bẫy bộ gõ Telex/Auto-correct (`lang={lang}`, `autoCorrect="off"`, `autoCapitalize="none"`, `spellCheck={false}`, `enterKeyHint="done"`) + nhắc chuyển bàn phím `EN`/`FR`; tăng vùng chạm nút `👁`, thêm nút chạm `💡 Gợi ý từ đang gõ` trên mobile (`sm:hidden`); chạm cụm Tiếng Việt để sáng khung cụm lớp 2; hỗ trợ xuất/chia sẻ `.json` trên Android qua `@capacitor/share` / `@capacitor/filesystem`; đồng bộ nền an toàn theo `@capacitor/app` `appStateChange` mà không ghi đè thẻ đang gõ dở.
- **Phase 5 (Capacitor Android & GitHub Actions Tự Động Build `.apk`):**
  - Khởi tạo cấu hình Capacitor Android (`appId: 'com.apphocngoaingu.app'`, `appName: 'AppHocNgoaiNgu'`, `webDir: 'dist/client'`, bộ icon Android từ `iconApp.png`).
  - Tạo workflow `.github/workflows/build-android-apk.yml` chạy full test + typecheck + build web + `npx cap sync android` + `./gradlew assembleRelease` (hỗ trợ ký bằng Keystore cố định qua GitHub Secrets để giữ cố định mã `SHA-1` cho Google OAuth Android, kèm fallback signed debug APK) và xuất Artifact `AppHocNgoaiNgu.apk` để tải thẳng về Samsung Galaxy A56 cài đặt.
- **Phase 6 (Kiểm Thử Nghiệm Thu Toàn Diện & Hướng Dẫn Cài Đặt):**
  - Viết đầy đủ unit, integration & parity tests cho toàn bộ Phase 1–5; chạy `npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build` đảm bảo PASS 100% (bao gồm cả 29 bài test cũ).
  - Tạo tài liệu `docs/08-huong-dan-cai-apk-va-google-drive-sync.md` hướng dẫn chi tiết từng bước thiết lập Google Cloud Console (bật Drive API, Publish OAuth sang *In Production* để không hết hạn 7 ngày, tạo Keystore lấy `SHA-1`, cấu hình 2 OAuth Client ID chung 1 Project, nạp GitHub Secrets) và cài `.apk` lên Samsung Galaxy A56, sau đó báo cáo tóm tắt toàn bộ kết quả.
```

