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

## Servidor local (modo actual)

En Windows, ejecuta **`iniciar_servidor.bat`**. Abre dos ventanas de `cmd`:

1. **Remover-Audio-Web - API (7860)**: logs en vivo del servidor FastAPI (`uvicorn web_api:app --workers 1`).
2. **Remover-Audio-Web - Tunel Cloudflare**: expone el puerto 7860 como `https://...trycloudflare.com`.

La primera vez descarga `UVR-MDX-NET-Inst_HQ_3.onnx` (66,8 MB) en `.runtime/models`. Los archivos temporales van en `.runtime/jobs` y se eliminan tras descargar o a los 15 minutos. Ambas carpetas están en `.gitignore`.

Para las dependencias locales (sin Gradio):

```bash
pip install -r requirements-local.txt
```

### Optimización de memoria

- `OMP_NUM_THREADS=1`, `ORT_INTRA_OP_NUM_THREADS=1`, `ORT_INTER_OP_NUM_THREADS=1`: limita la memoria de ONNX Runtime.
- `mdx_params` con `segment_size=128` y `overlap=0.125`: reduce el pico de RAM de ~1,5 GB a ~0,65 GB y acelera la inferencia en CPU.
- `Separator` se carga una sola vez (singleton) y se reutiliza bajo `Semaphore(1)`.

### Frontend local

```bash
cd frontend
npm install
cp .env.example .env.local   # poner la URL de tu túnel o del backend local
npm run dev
```

Si `NEXT_PUBLIC_API_URL` está vacío, el frontend usa rutas relativas (útil cuando backend y frontend comparten origen).

## Despliegue

- **Vercel**: sirve `frontend/` y define `NEXT_PUBLIC_API_URL` con la URL pública del backend (el `https://...trycloudflare.com` del túnel, o la URL de un Space si se reactiva). Si reinicias el túnel rápido, la URL cambia y hay que actualizar la variable y recompilar.
- **Hugging Face Spaces (opcional)**: el `README.md` incluye frontmatter para SDK Gradio; `app.py` monta la API en `gradio.Server`, y el `Dockerfile` sigue disponible para cuentas con Docker Spaces.
