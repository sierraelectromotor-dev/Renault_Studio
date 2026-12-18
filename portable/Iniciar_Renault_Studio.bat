@echo off
setlocal
title Renault Studio Portable - Sierra Electromotor
cd /d "%~dp0"

set "NODE_BIN=node"
if exist "%~dp0node.exe" set "NODE_BIN=%~dp0node.exe"

where %NODE_BIN% >nul 2>&1
if errorlevel 1 (
  echo [ERROR] No se encontro Node.js instalado en este PC.
  echo Instale Node.js LTS desde https://nodejs.org/ o copie node.exe junto a este archivo.
  pause
  exit /b 1
)

echo Iniciando servidor local Renault Studio en http://127.0.0.1:4173 ...
start "" /min "%NODE_BIN%" "%~dp0server.mjs"
timeout /t 2 /nobreak >nul

set "URL=http://127.0.0.1:4173"
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
  start "" "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" --app=%URL%
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
  start "" "%ProgramFiles%\Google\Chrome\Application\chrome.exe" --app=%URL%
) else (
  start "" %URL%
)
endlocal
