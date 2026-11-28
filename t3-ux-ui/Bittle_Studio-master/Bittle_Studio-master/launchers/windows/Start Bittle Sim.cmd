@echo off
rem Starts the simulation bridge: the Coop simulator (PyBullet) as a fake Bittle robot (ws://127.0.0.1:8791) and as a fake wifi camera (127.0.0.1:3333) for the Bittle Platform.
cd /d "%~dp0..\.."
if not exist ".venv\Scripts\python.exe" (
  echo Run Setup first to install Bittle Studio.
  pause
  exit /b 1
)
echo De simulatiebrug start. Open http://127.0.0.1:8791/ voor het live beeld. Start daarna "Start Bittle Platform", kies camerapoort wifi://127.0.0.1:3333 en verbind de robot met Simulatie.
echo Laat dit venster open. Druk hier Ctrl+C om te stoppen.
rem Default world: the Platform map "standaard-hok" if it exists, else the old coop scenario markers-poc. Extra options (for example --map other-map) are passed on.
set "SIMARGS=--scenario markers-poc"
if exist "platform-data\maps\standaard-hok.json" set "SIMARGS=--map standaard-hok"
".venv\Scripts\python.exe" app\sim_bridge.py %SIMARGS% %*
pause