"""Pre-descarga del modelo ONNX durante el `docker build`.

audio-separator resuelve la URL y el checksum del modelo desde su manifiesto, por
lo que usar `load_model()` aquí evita hardcodear enlaces que pueden caducar. El
objetivo es que en tiempo de ejecución el modelo ya esté en
`/home/user/app/models` y no haya que descargarlo.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

MODEL_NAME = "UVR-MDX-NET-Inst_HQ_3.onnx"
MODEL_DIR = Path(
    os.getenv("MODEL_DIR", str(Path(__file__).resolve().parent / ".runtime" / "models"))
)


def main() -> None:
    from audio_separator.separator import Separator

    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    logging.info("Descargando %s en %s ...", MODEL_NAME, MODEL_DIR)

    separator = Separator(
        model_file_dir=str(MODEL_DIR),
        output_dir=str(MODEL_DIR),
        log_level=logging.INFO,
    )
    separator.load_model(model_filename=MODEL_NAME)

    target = MODEL_DIR / MODEL_NAME
    if not target.is_file():
        raise RuntimeError(f"El modelo no se guardó en {target}")

    logging.info("Modelo listo: %s (%d bytes)", target, target.stat().st_size)


if __name__ == "__main__":
    main()
