@echo off
rem Bittle Studio: eenmalig installeren (Python-omgeving .venv met de pakketten uit app\requirements.txt).
cd /d "%~dp0"
set "PY="
for %%v in (3.12 3.11) do if not defined PY (py -%%v -c "" >nul 2>&1 && set "PY=py -%%v")
if not defined PY (python -c "" >nul 2>&1 && set "PY=python")
if not defined PY (
  echo Python 3.11 of 3.12 is nodig: https://www.python.org/downloads/ en vink "Add python.exe to PATH" aan.
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" %PY% -m venv .venv
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r app\requirements.txt
echo.
echo Klaar. Start Bittle Studio met "Start Bittle Studio.cmd".
pause
