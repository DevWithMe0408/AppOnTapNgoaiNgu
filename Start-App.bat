@echo off
setlocal EnableExtensions
cd /d "%~dp0"

:: Tu dong tao Shortcut co iconApp.ico ngay trong thu muc app (neu chua co)
if not exist "%~dp0AppOnTapNgoaiNgu.lnk" if exist "%~dp0iconApp.ico" (
  powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('%~dp0AppOnTapNgoaiNgu.lnk'); $s.TargetPath = '%~dp0Start-App-Silent.vbs'; $s.WorkingDirectory = '%~dp0'; $s.IconLocation = '%~dp0iconApp.ico,0'; $s.Description = 'Mo App On Tap Ngoai Ngu'; $s.Save()" >nul 2>nul
)

:: Dam bao tim thay Node.js LTS ngay ca khi Windows chua cap nhat PATH cua Explorer
if exist "C:\Program Files\nodejs\node.exe" (
  set "PATH=C:\Program Files\nodejs;%PATH%"
)

where node >nul 2>nul
if errorlevel 1 (
  echo [LOI] Khong tim thay Node.js tren may. Vui long cai dat Node.js LTS ^>= 22.13.
  pause
  exit /b 1
)

set "APP_PORT=3847"
set "APP_URL=http://127.0.0.1:%APP_PORT%"

:: Tim duong dan Microsoft Edge
set "EDGE_EXE=msedge"
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  set "EDGE_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
  set "EDGE_EXE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
)

:: Tu dong build Frontend neu chua co thu muc dist\client
if not exist "%~dp0dist\client\index.html" (
  echo [AppHocNgoaiNgu] Dang dong goi giao dien lan dau...
  call npm.cmd run build
)

:: Kiem tra xem Server da chay san tren cong 3847 chua
powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %APP_PORT%); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel% equ 0 (
  start "" "%EDGE_EXE%" --app=%APP_URL% --window-size=1080,800
  exit /b 0
)

:: Khoi chay tac vu cho cong 3847 san sang roi mo cua so Edge Desktop App Mode
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 50; $i++) { try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', %APP_PORT%); $c.Close(); Start-Process -FilePath '%EDGE_EXE%' -ArgumentList '--app=%APP_URL% --window-size=1080,800'; break } catch { Start-Sleep -Milliseconds 120 } }"

:: Chay Local Backend o che do DESKTOP_MODE=1 (tu dong dong SQLite DB khi tat cua so App)
set "PORT=%APP_PORT%"
set "DESKTOP_MODE=1"
node "%~dp0node_modules\tsx\dist\cli.mjs" "%~dp0src\server\index.ts"
