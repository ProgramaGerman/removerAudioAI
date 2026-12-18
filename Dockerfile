FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    MODEL_DIR=/home/user/app/models \
    JOBS_DIR=/tmp/remover_jobs

WORKDIR /home/user/app

# FFmpeg es necesario para la conversión universal de entrada y salida.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# uv instala las dependencias en el sistema (sin virtualenv dentro del contenedor).
RUN pip install --no-cache-dir uv

COPY requirements.txt .
RUN uv pip install --system -r requirements.txt \
    && uv pip install --system "audio-separator[cpu]" fastapi uvicorn python-multipart cachetools

# Pre-carga del modelo: se descarga en /home/user/app/models durante el build.
COPY download_model.py .
RUN python download_model.py

COPY web_api.py .

EXPOSE 7860

CMD ["uvicorn", "web_api:app", "--host", "0.0.0.0", "--port", "7860"]
