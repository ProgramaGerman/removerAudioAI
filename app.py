"""Entrypoint para Hugging Face Spaces con SDK Gradio (plan gratuito).

El plan gratuito de HF no permite Docker Spaces, así que la API FastAPI de
``web_api.py`` se monta dentro de ``gradio.Server`` (una subclase de FastAPI)
y se sirve en el puerto 7860. El Dockerfile sigue disponible para quien tenga
Docker Spaces habilitado.
"""

from __future__ import annotations

import asyncio
import logging
import os

# En un Space Gradio no hay carpeta /home/user/app garantizada.
os.environ.setdefault("JOBS_DIR", "/tmp/remover_jobs")
os.environ.setdefault("MODEL_DIR", "/tmp/removeraudioai_models")
# El modelo corre con ONNX CPU; evitar que PyTorch toque CUDA dentro del
# hardware ZeroGPU (su emulación falla si se inicializa CUDA fuera de @GPU).
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")

try:  # noqa: SIM105
    import torch  # noqa: E402

    torch.cuda.is_available = lambda: False  # type: ignore[assignment]
    torch.cuda.device_count = lambda: 0  # type: ignore[assignment]
except ImportError:
    pass

import web_api  # noqa: E402
from download_model import main as predownload_model  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from gradio import Server  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("removeraudioai.gradio")


try:
    import spaces

    @spaces.GPU
    def _zero_gpu_marker() -> None:
        """Exigido por el hardware ZeroGPU de HF al arrancar el Space."""
        return None

    @spaces.GPU
    def _separate_with_zero_gpu(wav_path, job_dir, output_format):
        """Ejecuta la separación dentro del contexto GPU de ZeroGPU."""
        return web_api.separate_audio(wav_path, job_dir, output_format)

    # process_job() resuelve esta función desde el módulo en tiempo de ejecución.
    web_api.separate_audio = _separate_with_zero_gpu

except ImportError:  # espacio en CPU o entorno local
    pass


def build_server() -> Server:
    """Crea el servidor de Gradio con las rutas de la API ya registradas."""
    server = Server()
    server.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    server.include_router(web_api.app.router)

    @server.on_event("startup")
    async def start_background_tasks() -> None:
        web_api.JOBS_DIR.mkdir(parents=True, exist_ok=True)
        server.state.cleanup_task = asyncio.create_task(web_api.periodic_cleanup())

    @server.on_event("shutdown")
    async def stop_background_tasks() -> None:
        task = getattr(server.state, "cleanup_task", None)
        if task is not None:
            task.cancel()

    return server


def main() -> None:
    logger.info("Pre-descargando %s en %s ...", web_api.MODEL_NAME, web_api.MODEL_DIR)
    predownload_model()
    logger.info("Modelo listo. Iniciando API en el puerto 7860")
    build_server().launch(server_name="0.0.0.0", server_port=7860, show_error=True)


if __name__ == "__main__":
    main()
