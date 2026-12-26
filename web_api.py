"""Backend FastAPI de removerAudioAI.

Estado en RAM con ``TTLCache``, concurrencia limitada por un ``asyncio.Semaphore``
y todo el trabajo pesado (FFmpeg + audio-separator) ejecutado con
``asyncio.to_thread`` para no bloquear el event loop. No hay base de datos y no
queda ningún archivo en disco después de la descarga.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
import threading
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from cachetools import TTLCache
from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("removeraudioai")

# --- Configuración ---------------------------------------------------------
MAX_FILE_SIZE = 40 * 1024 * 1024  # 40 MB
JOB_TTL = 900  # 15 minutos
CLEANUP_INTERVAL = 300  # 5 minutos
MODEL_NAME = "UVR-MDX-NET-Inst_HQ_3.onnx"
VALID_FORMATS = ("mp3", "wav", "flac", "ogg", "m4a")
TRACK_TYPES = ("instrumental", "vocals")
INPUT_EXTENSIONS = {
    ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".wma", ".opus",
    ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".flv", ".3gp",
}

BASE_DIR = Path(__file__).resolve().parent
JOBS_DIR = Path(os.getenv("JOBS_DIR", str(BASE_DIR / ".runtime" / "jobs")))
MODEL_DIR = Path(os.getenv("MODEL_DIR", str(BASE_DIR / ".runtime" / "models")))

# Modelo cargado una sola vez y reutilizado bajo el semáforo: evita recargar
# los pesos y recrear la sesión ONNX en cada trabajo (ahorro de RAM y tiempo).
_separator = None
_separator_lock = threading.Lock()


def get_separator():
    global _separator
    if _separator is None:
        with _separator_lock:
            if _separator is None:
                from audio_separator.separator import Separator

                JOBS_DIR.mkdir(parents=True, exist_ok=True)
                MODEL_DIR.mkdir(parents=True, exist_ok=True)
                separator = Separator(
                    model_file_dir=str(MODEL_DIR),
                    output_dir=str(JOBS_DIR),
                    output_format="WAV",
                    log_level=logging.INFO,
                    # segment_size=128 reduce el pico de RAM de ~1,5 GB a ~0,6 GB
                    # en este equipo (3,7 GB) y acelera la inferencia en CPU.
                    mdx_params={
                        "hop_length": 1024,
                        "segment_size": 128,
                        "overlap": 0.125,
                        "batch_size": 1,
                        "enable_denoise": False,
                    },
                )
                separator.load_model(model_filename=MODEL_NAME)
                _separator = separator
                logger.info("Modelo %s cargado en RAM (una sola vez)", MODEL_NAME)
    return _separator

MEDIA_TYPES = {
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "ogg": "audio/ogg",
    "m4a": "audio/mp4",
}

# --- Estado en RAM ---------------------------------------------------------
jobs: TTLCache[str, dict] = TTLCache(maxsize=1024, ttl=JOB_TTL)
downloaded: TTLCache[str, bool] = TTLCache(maxsize=2048, ttl=JOB_TTL)
semaphore = asyncio.Semaphore(1)


# --- Utilidades de sistema de archivos -------------------------------------
def safe_remove(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("No se pudo eliminar %s", path, exc_info=True)


def cleanup_old_jobs() -> None:
    """Borra carpetas de trabajos con más de 15 minutos de antigüedad."""
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    now = time.time()
    for folder in JOBS_DIR.iterdir():
        if not folder.is_dir():
            continue
        try:
            age = now - folder.stat().st_mtime
        except OSError:
            continue
        if age > JOB_TTL:
            shutil.rmtree(folder, ignore_errors=True)
            jobs.pop(folder.name, None)
            logger.info("Limpieza: eliminado job %s", folder.name)


async def periodic_cleanup() -> None:
    while True:
        await asyncio.sleep(CLEANUP_INTERVAL)
        await asyncio.to_thread(cleanup_old_jobs)


@asynccontextmanager
async def lifespan(_: FastAPI):
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    task = asyncio.create_task(periodic_cleanup())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


# --- Procesamiento de audio (siempre dentro de to_thread) ------------------
def ffmpeg_binary() -> str:
    """Localiza FFmpeg: PATH (Docker) o el binario de imageio-ffmpeg (Gradio)."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(
            "FFmpeg no está disponible. Instala ffmpeg o añade imageio-ffmpeg."
        ) from exc


def ffmpeg_convert(source: Path, target: Path, output_format: str) -> None:
    """Convierte cualquier audio/vídeo de entrada a WAV PCM estéreo 44.1 kHz."""
    command = [
        ffmpeg_binary(), "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(source), "-vn", "-ac", "2", "-ar", "44100",
        "-c:a", "pcm_s16le", str(target),
    ]
    result = subprocess.run(command, capture_output=True, check=False)
    if result.returncode != 0:
        detail = result.stderr.decode(errors="ignore").strip()
        raise RuntimeError(f"FFmpeg no pudo convertir el archivo: {detail}")


def ffmpeg_transcode(source: Path, target: Path, output_format: str) -> None:
    """Codifica una pista WAV al formato de salida solicitado."""
    fmt = output_format.lower()
    if fmt == "wav":
        if source.resolve() != target.resolve():
            shutil.copyfile(source, target)
        return

    codecs = {
        "mp3": ["-codec:a", "libmp3lame", "-q:a", "2"],
        "flac": ["-codec:a", "flac"],
        "ogg": ["-codec:a", "libvorbis", "-q:a", "4"],
        "m4a": ["-codec:a", "aac", "-b:a", "192k"],
    }
    command = [
        ffmpeg_binary(), "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(source), *codecs[fmt], str(target),
    ]
    result = subprocess.run(command, capture_output=True, check=False)
    if result.returncode != 0:
        detail = result.stderr.decode(errors="ignore").strip()
        raise RuntimeError(f"FFmpeg no pudo codificar a {fmt.upper()}: {detail}")


def resolve_output_files(results, job_dir: Path) -> list[Path]:
    """audio-separator puede devolver rutas relativas o absolutas."""
    resolved: list[Path] = []
    for raw in results or []:
        candidate = Path(str(raw))
        options = [candidate]
        if not candidate.is_absolute():
            options = [
                job_dir / candidate,
                JOBS_DIR / candidate,
                Path.cwd() / candidate,
                candidate,
            ]
        options.extend([job_dir / candidate.name, JOBS_DIR / candidate.name])
        for option in options:
            if option.is_file() and option not in resolved:
                resolved.append(option)
                break

    # Respaldo: buscar en la carpeta del job (y subcarpetas) por si el
    # separador escribió las pistas con otro nombre.
    if not resolved:
        for folder in (job_dir, *[p for p in job_dir.iterdir() if p.is_dir()]):
            for pattern in ("*Instrumental*", "*Vocals*"):
                resolved.extend(p for p in folder.glob(pattern) if p.is_file())
    return resolved


def classify_track(path: Path) -> str | None:
    name = path.stem.lower()
    if "instrument" in name:
        return "instrumental"
    if "vocal" in name:
        return "vocals"
    return None


def separate_audio(wav_path: Path, job_dir: Path, output_format: str) -> dict[str, Path]:
    """Separa en instrumental/voz y deja solo los archivos listos para descarga."""
    separator = get_separator()
    # Se ejecuta bajo Semaphore(1), así que reapuntar la salida es seguro.
    separator.output_dir = str(job_dir)
    results = separator.separate(str(wav_path))
    raw_files = resolve_output_files(results, job_dir)

    tracks: dict[str, Path] = {}
    for source in raw_files:
        kind = classify_track(source)
        if kind is None or kind in tracks:
            continue
        target = job_dir / f"{kind}.{output_format}"
        ffmpeg_transcode(source, target, output_format)
        tracks[kind] = target
        if source.resolve() != target.resolve():
            safe_remove(source)  # liberar el WAV intermedio cuanto antes

    # Respaldo por orden si el separador no usó nombres reconocibles.
    if len(tracks) < 2 and len(raw_files) >= 2:
        for kind, source in zip(TRACK_TYPES, raw_files):
            if kind not in tracks:
                target = job_dir / f"{kind}.{output_format}"
                ffmpeg_transcode(source, target, output_format)
                tracks[kind] = target
                if source.resolve() != target.resolve():
                    safe_remove(source)

    track_paths = {path.resolve() for path in tracks.values()}
    for source in raw_files:
        if source.resolve() not in track_paths:
            safe_remove(source)
    safe_remove(wav_path)

    if set(TRACK_TYPES) - set(tracks):
        raise RuntimeError("No se pudieron generar las dos pistas (instrumental y voz).")
    return tracks


async def process_job(job_id: str, job_dir: Path, output_format: str) -> None:
    """Task en segundo plano: un archivo a la vez, sin bloquear el event loop."""
    async with semaphore:
        try:
            entry = jobs.get(job_id)
            if entry is None:
                shutil.rmtree(job_dir, ignore_errors=True)
                return

            entry.update(
                status="processing",
                message="Separando audio con IA...",
                format=output_format,
            )

            originals = list(job_dir.glob("original.*"))
            if not originals:
                raise RuntimeError("No se encontró el archivo subido.")

            wav_path = job_dir / "input.wav"
            await asyncio.to_thread(ffmpeg_convert, originals[0], wav_path, output_format)
            safe_remove(originals[0])  # borrar original apenas se convierte a WAV

            tracks = await asyncio.to_thread(
                separate_audio, wav_path, job_dir, output_format
            )

            entry = jobs.get(job_id)
            if entry is None:
                shutil.rmtree(job_dir, ignore_errors=True)
                return
            entry.update(
                status="completed",
                message="Procesamiento completado. Descarga tus pistas.",
                format=output_format,
                tracks={kind: str(path) for kind, path in tracks.items()},
            )
        except Exception as exc:  # noqa: BLE001 - cualquier fallo se reporta al cliente
            logger.exception("Error procesando el job %s", job_id)
            entry = jobs.get(job_id)
            if entry is not None:
                detail = str(exc).strip()
                entry.update(
                    status="failed",
                    message=f"Error: {type(exc).__name__}{f': {detail}' if detail else ''}",
                    format=output_format,
                )
            shutil.rmtree(job_dir, ignore_errors=True)


def delete_downloaded_track(job_id: str, track_type: str, path: Path) -> None:
    """BackgroundTask: borrar la pista inmediatamente después de enviarla."""
    safe_remove(path)
    downloaded[f"{job_id}/{track_type}"] = True

    entry = jobs.get(job_id)
    if entry is not None:
        tracks = entry.get("tracks") or {}
        tracks.pop(track_type, None)
        entry["tracks"] = tracks
        if not tracks:
            shutil.rmtree(JOBS_DIR / job_id, ignore_errors=True)
            jobs.pop(job_id, None)


# --- Aplicación ------------------------------------------------------------
app = FastAPI(title="removerAudioAI API", version="1.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "queue_busy": semaphore.locked()}


@app.post("/api/v1/separate")
async def separate(
    file: UploadFile = File(...),
    output_format: str = Form("mp3"),
) -> dict:
    fmt = output_format.lower().strip()
    if fmt not in VALID_FORMATS:
        raise HTTPException(
            status_code=400,
            detail=f"Formato no válido. Usa uno de: {', '.join(VALID_FORMATS)}",
        )

    job_id = str(uuid.uuid4())
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    suffix = Path(file.filename or "input").suffix.lower()
    if suffix not in INPUT_EXTENSIONS:
        suffix = ".bin"  # FFmpeg detecta el códec por el contenido

    original = job_dir / f"original{suffix}"
    size = 0
    try:
        with original.open("wb") as buffer:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_FILE_SIZE:
                    raise HTTPException(status_code=413, detail="El archivo supera los 40 MB.")
                buffer.write(chunk)
    except Exception:
        shutil.rmtree(job_dir, ignore_errors=True)
        raise

    jobs[job_id] = {
        "status": "queued",
        "message": "En cola de procesamiento...",
        "format": fmt,
        "tracks": {},
    }
    asyncio.create_task(process_job(job_id, job_dir, fmt))
    return {"job_id": job_id, "status": "queued"}


@app.get("/api/v1/status/{job_id}")
async def status(job_id: str) -> dict:
    entry = jobs.get(job_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="Trabajo no encontrado o expirado.")
    return {
        "status": entry["status"],
        "message": entry["message"],
        "format": entry.get("format"),
    }


@app.get("/api/v1/download/{job_id}/{track_type}")
async def download(
    job_id: str,
    track_type: str,
    background_tasks: BackgroundTasks,
) -> FileResponse:
    if Path(job_id).name != job_id or track_type not in TRACK_TYPES:
        raise HTTPException(status_code=400, detail="Solicitud de descarga no válida.")

    tombstone = f"{job_id}/{track_type}"
    entry = jobs.get(job_id)
    if entry is None:
        if downloaded.get(tombstone):
            raise HTTPException(status_code=410, detail="La pista ya fue descargada y eliminada.")
        raise HTTPException(status_code=404, detail="Trabajo no encontrado o expirado.")

    tracks = entry.get("tracks") or {}
    track = tracks.get(track_type)
    if not track or not Path(track).is_file():
        if downloaded.get(tombstone):
            raise HTTPException(status_code=410, detail="La pista ya fue descargada y eliminada.")
        raise HTTPException(status_code=404, detail="La pista no está disponible.")

    path = Path(track)
    extension = path.suffix.lstrip(".").lower()
    # Se marca antes de responder para evitar una segunda descarga concurrente
    # mientras el BackgroundTask todavía no ha eliminado el archivo.
    entry["tracks"] = {k: v for k, v in tracks.items() if k != track_type}
    downloaded[f"{job_id}/{track_type}"] = True
    background_tasks.add_task(delete_downloaded_track, job_id, track_type, path)
    return FileResponse(
        path,
        filename=f"removeraudioai_{track_type}.{extension}",
        media_type=MEDIA_TYPES.get(extension, "application/octet-stream"),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=7860)
