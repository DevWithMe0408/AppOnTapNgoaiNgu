# 08. Hướng Dẫn Cài Đặt APK Lên Samsung Galaxy A56 & Đồng Bộ Google Drive `drive.appdata`

Tài liệu này hướng dẫn từng bước thiết lập **đồng bộ hai chiều Windows Desktop ↔ Samsung Galaxy A56** thông qua vùng dữ liệu ẩn riêng của ứng dụng trên Google Drive (`drive.appdata`, nén Gzip) và cách xuất / cài đặt file `.apk` tự động qua **GitHub Actions** (không cần cài Android Studio nặng máy trên Laptop).

---

## Phần 1: Thiết Lập Google Cloud Console (Làm 1 Lần Duy Nhất, ~5 Phút)

> **Lưu ý quan trọng:** Cả **Windows Desktop** và **Android APK** dùng **chung 1 Google Cloud Project** để nhìn thấy cùng 1 thư mục ẩn `appDataFolder` trên Google Drive của bạn.

1. Truy cập [Google Cloud Console](https://console.cloud.google.com/) và tạo Project mới tên **`AppHocNgoaiNgu`**.
2. Vào **APIs & Services → Library** → tìm **`Google Drive API`** → bấm **Enable**.
3. Vào **APIs & Services → OAuth consent screen** (hoặc **Google Auth Platform**):
   - Chọn **External** → điền tên app `AppHocNgoaiNgu`, email hỗ trợ là Gmail của bạn.
   - Thêm các scope (đều là non-sensitive):
     - `https://www.googleapis.com/auth/drive.appdata`
     - `email`
     - `profile`
     - `openid`
   - **Quan trọng để không bị hết hạn đăng nhập sau 7 ngày:** Chuyển trạng thái Publishing status từ *Testing* sang **In Production** (bấm **Publish App**). Vì app dùng non-sensitive scope `drive.appdata` cho cá nhân nên bạn không cần chờ Google duyệt rườm rà.

---

## Phần 2: Tạo Keystore Cố Định & Lấy Mã `SHA-1` (Giữ Ổn Định OAuth Cho Android)

Chạy lệnh sau trên máy (cần JDK `keytool` có sẵn hoặc tạo nhanh trên Git Bash / WSL):

```bash
keytool -genkeypair -v \
  -keystore apphocngoaingu-release.keystore \
  -alias apphocngoaingu \
  -keyalg RSA -keysize 2048 -validity 10000
```

Lấy mã `SHA-1` để khai báo cho Google OAuth Android:

```bash
keytool -list -v -keystore apphocngoaingu-release.keystore -alias apphocngoaingu
```

Sao chép dòng **`SHA1: AA:BB:CC:...`**.

> **Bảo mật:** Giữ file `.keystore` ở nơi an toàn ngoài thư mục Git (tuyệt đối không commit lên GitHub công khai).

---

## Phần 3: Tạo 2 OAuth Client ID (Trong Cùng 1 Project)

Vào **APIs & Services → Credentials → Create Credentials → OAuth client ID**:

1. **Client ID #1 — Dành cho Windows Desktop:**
   - Application type: **`Desktop app`**
   - Name: `AppHocNgoaiNgu Desktop`
   - Lưu lại **`Client ID`** (`xxxx.apps.googleusercontent.com`) và **`Client Secret`** (nếu có).
2. **Client ID #2 — Dành cho Android (Samsung Galaxy A56):**
   - Application type: **`Android`**
   - Name: `AppHocNgoaiNgu Android`
   - Package name: **`com.apphocngoaingu.app`** *(phải khớp chính xác với `capacitor.config.ts`)*
   - SHA-1 certificate fingerprint: dán mã **`SHA-1`** vừa lấy ở Phần 2.

---

## Phần 4: Nạp GitHub Secrets Để GitHub Actions Tự Build & Ký `.apk`

1. Mã hóa file Keystore sang Base64 (trên PowerShell):
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("apphocngoaingu-release.keystore")) | Set-Clipboard
   ```
2. Vào GitHub Repository → **Settings → Secrets and variables → Actions → New repository secret**, thêm 4 biến:
   - `ANDROID_KEYSTORE_BASE64`: nội dung Base64 vừa copy
   - `ANDROID_KEYSTORE_PASSWORD`: mật khẩu keystore
   - `ANDROID_KEY_ALIAS`: `apphocngoaingu`
   - `ANDROID_KEY_PASSWORD`: mật khẩu key
3. Nếu chưa nạp 4 secret trên, workflow [`.github/workflows/build-android-apk.yml`](../.github/workflows/build-android-apk.yml) vẫn tự động fallback sang xuất bản **Debug APK** để bạn cài thử ngay.

---

## Phần 5: Tải & Cài Đặt `AppHocNgoaiNgu.apk` Lên Samsung Galaxy A56

1. Push nhánh lên GitHub hoặc vào tab **Actions → Build Android APK (Samsung Galaxy A56) → Run workflow**.
2. Chờ workflow chạy xong (kiểm tra tự động `npm test` → `npm run typecheck` → `npm run build` → `cap sync android` → Gradle build APK).
3. Mở bản chạy thành công → tải Artifact **`AppHocNgoaiNgu-Android-APK`** → giải nén được **`AppHocNgoaiNgu.apk`**.
4. Chuyển file `AppHocNgoaiNgu.apk` sang Samsung Galaxy A56 → chạm để cài đặt (bật cho phép cài ứng dụng từ nguồn không xác định nếu One UI 7 hỏi).

---

## Phần 6: Mẹo Sử Dụng Mượt Mà Trên Samsung Galaxy A56

1. **Chống bẫy bộ gõ Tiếng Việt (Telex):** Khi ôn câu Tiếng Pháp hoặc Tiếng Anh, chuyển nhanh bàn phím Samsung / Gboard sang **`EN`** hoặc **`FR`** để tránh Telex tự biến `fais -> fái`, `par -> pả`.
2. **Xem gợi ý nhanh:** Chạm biểu tượng con mắt **`👁`** trên đầu ô từ hoặc bấm nút **`💡 Gợi ý từ đang gõ`** ngay dưới ô nhập.
3. **Sáng khung cụm lớp 2:** Chạm trực tiếp vào cụm highlight màu trong đề bài Tiếng Việt.
4. **Phát âm Tiếng Anh / Tiếng Pháp Offline:** Vào **Cài đặt Samsung → Quản lý chung → Chuyển văn bản thành giọng nói** → tải sẵn gói giọng `English (US)` và `French (France)`.
5. **Kết nối đồng bộ trên Windows Desktop:**
   - Mở tab **Cài đặt** → Khối **4. Sao lưu & Đồng bộ** → chọn **Google Drive AppData**.
   - Dán **Desktop OAuth Client ID** (và Client Secret nếu có) → bấm **Kết nối Google**.
   - Token đăng nhập được lưu tách biệt tại **`%LOCALAPPDATA%\AppHocNgoaiNgu\google-oauth.json`** (ngoài OneDrive & ngoài Git, tuyệt đối không lưu trong `data/learning.db`).
6. **Khởi động & Sao lưu thủ công:** Luôn có thể dùng **Xuất Backup `.json`** (trên Android mở menu Chia sẻ lưu vào Drive / Zalo / Files) và **Tải bản sao Cloud (.json)** bất cứ lúc nào.
