@echo off
chcp 65001 >nul
title Remover-Audio-Web · Lanzador local
cd /d "%~dp0"

set "JOBS_DIR=%CD%\.runtime\jobs"
set "MODEL_DIR=%CD%\.runtime\models"
set "OMP_NUM_THREADS=1"
set "ORT_INTRA_OP_NUM_THREADS=1"
set "ORT_INTER_OP_NUM_THREADS=1"
set "PYTHONUNBUFFERED=1"

if not exist "%JOBS_DIR%" mkdir "%JOBS_DIR%"
if not exist "%MODEL_DIR%" mkdir "%MODEL_DIR%"

echo === Remover-Audio-Web (servidor local) ===
echo.

if not exist "%MODEL_DIR%\UVR-MDX-NET-Inst_HQ_3.onnx" (
  echo [1/3] Descargando modelo IA (solo la primera vez)...
  python download_model.py
  if errorlevel 1 (
    echo ERROR: no se pudo descargar el modelo. Revisa tu conexion.
    pause
    exit /b 1
  )
) else (
  echo [1/3] Modelo IA ya disponible en .runtime\models
)

echo [2/3] Abriendo la API en el puerto 7860...
start "Remover-Audio-Web - API (7860)" cmd /k "python -m uvicorn web_api:app --host 0.0.0.0 --port 7860 --workers 1"

timeout /t 3 /nobreak >nul

where cloudflared >nul 2>nul
if errorlevel 1 (
  echo [3/3] cloudflared no esta instalado.
  echo Instalalo con:  winget install --id Cloudflare.cloudflared
  echo o descarga el ejecutable desde:
  echo https://github.com/cloudflare/cloudflared/releases
  echo La API local ya esta corriendo en http://localhost:7860
  pause
  exit /b 1
)

echo [3/3] Abriendo tunel de Cloudflare...
start "Remover-Audio-Web - Tunel Cloudflare" cmd /k "cloudflared tunnel --url http://localhost:7860"

echo.
echo =====================================================================
echo Copia la URL https://...trycloudflare.com de la ventana del tunel
echo y configurdala como NEXT_PUBLIC_API_URL en Vercel.
echo Deja abiertas las dos ventanas (API y Tunel) mientras uses la web.
echo =====================================================================
pause
