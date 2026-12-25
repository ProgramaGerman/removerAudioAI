---
title: Remover-Audio-Web
emoji: 🎧
colorFrom: green
colorTo: gray
sdk: gradio
app_port: 7860
pinned: false
---

# Remover-Audio-Web

![Logo de Remover-Audio-Web](frontend/public/logo.svg)

Separador de voces e instrumentales con IA, **gratuito y sin base de datos**. Sube un archivo de audio o vídeo, elige el formato de salida y descarga las dos pistas. Nada se almacena de forma permanente: cada pista se elimina del servidor justo después de descargarla, y los trabajos sin descargar caducan a los 15 minutos.

## Arquitectura

| Capa | Tecnología | Despliegue |
| --- | --- | --- |
| Backend + motor IA | FastAPI (vía `gradio.Server` o Uvicorn, puerto `7860`), FFmpeg, `audio-separator[cpu]` con `UVR-MDX-NET-Inst_HQ_3.onnx`, `cachetools.TTLCache` | Hugging Face Spaces (SDK Gradio; Docker opcional) |
| Frontend | Next.js (App Router, TypeScript) + Tailwind CSS + `lucide-react` | Vercel |

- **Cero bases de datos**: el estado de los trabajos vive en `TTLCache` (RAM).
- **Concurrencia**: `asyncio.Semaphore(1)` procesa un máximo de un archivo a la vez; FFmpeg y el modelo se ejecutan en `asyncio.to_thread(...)` para no bloquear las consultas de estado.
- **Privacidad**: archivos temporales en `/tmp/remover_jobs/{job_id}`, pesos del modelo en `MODEL_DIR` (`/home/user/app/models` en Docker, `/tmp/removeraudioai_models` en Gradio), borrado inmediato tras la descarga y limpieza automática cada 5 minutos de todo lo que tenga más de 15 minutos.

## API

| Método | Endpoint | Descripción |
| --- | --- | --- |
| `GET` | `/health` | `{"status": "ok", "queue_busy": bool}` |
| `POST` | `/api/v1/separate` | `multipart/form-data` con `file` y `output_format` (`mp3`, `wav`, `flac`, `ogg`, `m4a`). Máximo 40 MB. Devuelve `{"job_id", "status": "queued"}`. |
| `GET` | `/api/v1/status/{job_id}` | `queued`, `processing`, `completed` o `failed`, con `message` y `format`. `404` si expiró. |
| `GET` | `/api/v1/download/{job_id}/{track_type}` | `track_type` = `instrumental` o `vocals`. Borra el archivo tras enviarlo (`410` si ya se descargó). |

## Desarrollo local

Backend:

```bash
pip install -r requirements.txt
uvicorn web_api:app --host 0.0.0.0 --port 7860
```

Frontend:

```bash
cd frontend
npm install
cp .env.example .env.local   # apunta a tu espacio de Hugging Face
npm run dev
```

Si `NEXT_PUBLIC_API_URL` está vacío, el frontend usa rutas relativas (útil cuando backend y frontend comparten origen).

## Despliegue

- **Hugging Face Spaces**: este mismo repositorio es un Space con **SDK Gradio** (gratis). `app.py` monta las rutas de `web_api.py` en `gradio.Server` y pre-descarga el modelo al arrancar. Si tu cuenta tiene Docker Spaces, cambia la cabecera a `sdk: docker`: el `Dockerfile` pre-descarga el modelo durante `docker build` y sirve `web_api:app` con Uvicorn.
- **Vercel**: importa el directorio `frontend/` como proyecto Next.js y define `NEXT_PUBLIC_API_URL` con la URL del Space, por ejemplo `https://tu-usuario-removeraudioai.hf.space`.
