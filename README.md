# AppOnTapNgoaiNgu — Ứng Dụng Ôn Tập Câu Tiếng Anh & Tiếng Pháp

Ứng dụng desktop chạy cục bộ (**Local-First**) giúp luyện phản xạ dịch và gõ câu **Tiếng Anh** / **Tiếng Pháp** theo phương pháp lặp lại ngắt quãng (**SRS**), lưu dữ liệu an toàn bằng SQLite ngay trên máy cá nhân.

---

## Tính năng nổi bật

- **Tách riêng chế độ ngôn ngữ:** Chọn học **Tiếng Anh** hoặc **Tiếng Pháp** độc lập ngay từ màn hình chính.
- **Ôn tập theo cụm từ trọng tâm:** Đề bài Tiếng Việt tự nhiên, highlight đồng màu các cụm từ ánh xạ (hỗ trợ đảo vị trí cụm giữa Tiếng Việt và Anh/Pháp).
- **Gợi ý ô chữ `*` & gõ không dấu thông minh:**
  - Hiển thị số lượng ký tự cần gõ của từng từ bằng dấu `*`, kèm nút `👁` xem gợi ý riêng từng từ khi bí.
  - Tự động bỏ qua dấu câu và dấu phụ khi chấm bài (ví dụ Tiếng Pháp: gõ `ecole` cho `école`, `lecole` cho `l'école`, `soeur` cho `sœur`).
- **Phát âm chuẩn (TTS) sau khi hoàn thành:** Khi gõ đúng 100% câu, khung xanh lá mở ra câu chuẩn đầy đủ dấu kèm nút loa `🔊` nghe cả câu và cho phép bấm trực tiếp vào từng từ để nghe phát âm riêng.
- **Hỗ trợ đa dạng mẫu câu:** Câu đơn (`STANDALONE`), câu hỏi chưa có đáp án (`QUESTION_ONLY`), và cặp Hỏi – Đáp (`QA_PAIR` — tự động xếp ôn lại cả cặp nếu bạn quên 1 trong 2 câu).
- **Nhập / đồng bộ dữ liệu kiểu Anki:** Hỗ trợ import file `.csv` từ giao diện hoặc đồng bộ qua `imports/master-data.csv` mà vẫn giữ nguyên tiến độ và lịch ôn tập cũ.
- **Chế độ Desktop gọn nhẹ:** Mở như một ứng dụng độc lập qua Microsoft Edge (`--app` mode), tự động đóng kết nối cơ sở dữ liệu sạch sẽ khi tắt cửa sổ.

---

## Yêu cầu hệ thống

- **Hệ điều hành:** Windows 10 / Windows 11 (đã có sẵn trình duyệt Microsoft Edge).
- **Node.js:** Phiên bản **LTS >= 22.13** *(bắt buộc từ 22.13 trở lên để dùng `node:sqlite` tích hợp sẵn, không cần cài thêm công cụ biên dịch C++ hay Database ngoài)*.

---

## Hướng dẫn cài đặt cho người mới

### Bước 1: Cài đặt Node.js
1. Truy cập trang chủ [nodejs.org](https://nodejs.org/).
2. Tải bản **LTS** (khuyên dùng bản **22.x** trở lên) và cài đặt bình thường (bấm *Next* cho đến khi hoàn tất).
3. Kiểm tra lại bằng cách mở **Command Prompt** hoặc **PowerShell**, gõ:
   ```powershell
   node -v
   ```
   Nếu hiện `v22.13.0` trở lên là đạt yêu cầu.

### Bước 2: Tải mã nguồn ứng dụng
Bạn có thể chọn **1 trong 2 cách** sau:

- **Cách A — Tải file ZIP (Không cần biết Git):**
  1. Ở trang GitHub này, bấm nút màu xanh **`<> Code`** → chọn **`Download ZIP`**.
  2. Giải nén file vừa tải vào thư mục bạn muốn (ví dụ `D:\AppOnTapNgoaiNgu`).

- **Cách B — Dùng Git:**
  ```powershell
  git clone https://github.com/DevWithMe0408/AppOnTapNgoaiNgu.git
  cd AppOnTapNgoaiNgu
  ```

### Bước 3: Cài đặt thư viện (chỉ làm 1 lần duy nhất)
1. Mở thư mục dự án vừa giải nén/clone.
2. Nhấp vào thanh địa chỉ của File Explorer, gõ `cmd` rồi nhấn **Enter** (để mở Command Prompt ngay tại thư mục đó).
3. Chạy lệnh:
   ```bat
   npm install
   ```
   Chờ khoảng 30 giây – 1 phút để tải xong các gói cần thiết.

### Bước 4: Mở ứng dụng và bắt đầu học
- **Chỉ cần bấm đúp vào 1 file duy nhất:** **`AppOnTapNgoaiNgu.exe`** (file có sẵn biểu tượng của ứng dụng, mở trực tiếp không hiện cửa sổ dòng lệnh đen).
  - Lần đầu tiên chạy, app sẽ tự động đóng gói giao diện (`dist/client`), tạo file cơ sở dữ liệu sạch tại `data/learning.db` và nạp sẵn các câu mẫu từ `imports/master-data.csv` (vui lòng chờ khoảng 5–10 giây để cửa sổ app hiện lên).
  - *(Nếu Windows SmartScreen hiện cảnh báo bảo vệ ở lần mở đầu tiên sau khi tải từ GitHub, bạn bấm **More info** → **Run anyway**; hoặc có thể mở thay thế bằng `Start-App.bat`.)*
  - Mẹo: Bạn có thể bấm chuột phải vào `AppOnTapNgoaiNgu.exe` → **Send to → Desktop (create shortcut)** để đưa biểu tượng app ra ngoài màn hình chính.

---

## Thêm bộ câu học mới

1. Mở ứng dụng → vào mục **Import CSV** trên giao diện để tải lên file `.csv` của bạn (có thể tham khảo định dạng mẫu trong `imports/sample-import.csv` hoặc `imports/master-data.csv`).
2. Hoặc chỉnh sửa trực tiếp file `imports/master-data.csv` rồi chạy lệnh đồng bộ:
   ```bat
   npm run import:sync
   ```

---

## Các lệnh dành cho lập trình viên

| Lệnh | Mô tả |
| :--- | :--- |
| `npm run dev` | Chạy đồng thời backend (`tsx watch`) và frontend (`vite`) ở chế độ phát triển |
| `npm run build` | Build giao diện React vào `dist/client` |
| `npm run start` | Khởi chạy server cục bộ |
| `npm run import:sync` | Đồng bộ dữ liệu từ `imports/master-data.csv` vào SQLite |
| `npm run typecheck` | Kiểm tra kiểu TypeScript (`tsc --noEmit`) |
| `npm test` | Chạy toàn bộ unit test với Vitest |

---

## Công nghệ sử dụng

- **Runtime & Database:** Node.js (`>= 22.13`), `node:sqlite` (`DatabaseSync`)
- **Backend:** TypeScript, Hono, `@hono/node-server`
- **Frontend:** React 19, Vite, TailwindCSS v4, Lucide Icons
- **Kiểm thử:** Vitest
