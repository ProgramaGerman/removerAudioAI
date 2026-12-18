"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  AudioLines,
  CheckCircle2,
  Download,
  LoaderCircle,
  Mic2,
  Music2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  XCircle,
  type LucideIcon,
} from "lucide-react";

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
const MAX_FILE_SIZE = 40 * 1024 * 1024;
const FORMATS = ["mp3", "wav", "flac", "ogg", "m4a"] as const;

type Format = (typeof FORMATS)[number];
type JobStatus = "idle" | "queued" | "processing" | "completed" | "failed";
type TrackType = "instrumental" | "vocals";
type StatusResponse = {
  status: "queued" | "processing" | "completed" | "failed";
  message: string;
  format: string | null;
};

const MEDIA_PATTERN =
  /\.(mp3|wav|flac|ogg|oga|m4a|aac|wma|opus|mp4|mkv|webm|mov|avi|m4v|flv|3gp)$/i;

const TRACKS: { key: TrackType; title: string; description: string; icon: LucideIcon }[] = [
  {
    key: "instrumental",
    title: "Instrumental",
    description: "La música sin voz, lista para tu proyecto.",
    icon: Music2,
  },
  {
    key: "vocals",
    title: "Voz",
    description: "La voz aislada con calidad de estudio.",
    icon: Mic2,
  },
];

function humanSize(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as {
    detail?: unknown;
    message?: unknown;
  };
  const detail = data.detail ?? data.message;
  return typeof detail === "string" ? detail : fallback;
}

function StatusIndicator({ status, message }: { status: JobStatus; message: string }) {
  const waiting = status === "queued" || status === "processing";
  const Icon =
    status === "completed" ? CheckCircle2 : status === "failed" ? XCircle : LoaderCircle;

  return (
    <div
      className={`flex items-start gap-4 rounded-xl border border-panel-border bg-panel/70 p-4 ${
        status === "completed" ? "glow-emerald" : ""
      }`}
      role="status"
      aria-live="polite"
    >
      <Icon
        size={22}
        className={`mt-0.5 shrink-0 ${
          status === "completed"
            ? "text-emerald-light"
            : status === "failed"
              ? "text-red-400"
              : "animate-spin text-emerald-bright"
        }`}
      />
      <div>
        <p className="text-sm font-semibold text-ink">
          {status === "queued"
            ? "En cola de procesamiento..."
            : status === "processing"
              ? "Separando audio con IA..."
              : status === "completed"
                ? "Listo para descargar"
                : status === "failed"
                  ? "No se pudo completar"
                  : ""}
        </p>
        <p className="mt-1 text-sm text-ink-muted">{message}</p>
        {waiting && (
          <p className="mt-2 text-xs text-ink-muted/70">
            Esto puede tardar unos segundos. No cierres esta pestaña.
          </p>
        )}
      </div>
    </div>
  );
}

export default function Home() {
  const [file, setFile] = useState<File | null>(null);
  const [format, setFormat] = useState<Format>("mp3");
  const [jobId, setJobId] = useState<string | null>(null);
  const [status, setStatus] = useState<JobStatus>("idle");
  const [message, setMessage] = useState("");
  const [formatUsed, setFormatUsed] = useState<Format>("mp3");
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [downloaded, setDownloaded] = useState<Record<TrackType, boolean>>({
    instrumental: false,
    vocals: false,
  });
  const [downloading, setDownloading] = useState<Record<TrackType, boolean>>({
    instrumental: false,
    vocals: false,
  });

  const busy = isUploading || status === "queued" || status === "processing";

  // Polling cada 3 segundos mientras el trabajo está en cola o procesándose.
  useEffect(() => {
    if (!jobId || (status !== "queued" && status !== "processing")) return;

    let active = true;
    const poll = async () => {
      try {
        const response = await fetch(`${API_URL}/api/v1/status/${jobId}`);
        if (!response.ok) {
          throw new Error(await errorMessage(response, "No se pudo consultar el estado."));
        }
        const data = (await response.json()) as StatusResponse;
        if (!active) return;
        setStatus(data.status);
        setMessage(data.message);
        if (data.format) {
          setFormatUsed(data.format as Format);
        }
      } catch (err) {
        if (!active) return;
        setStatus("failed");
        setMessage(err instanceof Error ? err.message : "Error de conexión con el servidor.");
      }
    };

    const interval = window.setInterval(poll, 3000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [jobId, status]);

  const handleFile = useCallback((candidate: File | null) => {
    if (!candidate) return;
    const isMedia =
      candidate.type.startsWith("audio/") ||
      candidate.type.startsWith("video/") ||
      MEDIA_PATTERN.test(candidate.name);

    if (!isMedia) {
      setError("Formato no soportado. Sube un archivo de audio o vídeo.");
      return;
    }
    if (candidate.size > MAX_FILE_SIZE) {
      setError("El archivo supera el límite máximo de 40 MB.");
      return;
    }

    setError(null);
    setFile(candidate);
    setJobId(null);
    setStatus("idle");
    setMessage("");
    setDownloaded({ instrumental: false, vocals: false });
  }, []);

  const handleUpload = async () => {
    if (!file || busy) return;
    setIsUploading(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("output_format", format);

      const response = await fetch(`${API_URL}/api/v1/separate`, {
        method: "POST",
        body,
      });
      if (!response.ok) {
        throw new Error(await errorMessage(response, "No se pudo subir el archivo."));
      }
      const data = (await response.json()) as { job_id: string; status: string };
      setJobId(data.job_id);
      setFormatUsed(format);
      setStatus("queued");
      setMessage("En cola de procesamiento...");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error de conexión con el servidor.");
    } finally {
      setIsUploading(false);
    }
  };

  const handleDownload = async (track: TrackType) => {
    if (!jobId || downloaded[track] || downloading[track]) return;
    setDownloading((prev) => ({ ...prev, [track]: true }));
    setError(null);
    try {
      const response = await fetch(`${API_URL}/api/v1/download/${jobId}/${track}`);
      if (!response.ok) {
        throw new Error(await errorMessage(response, "No se pudo descargar la pista."));
      }

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `removeraudioai_${track}.${formatUsed}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      setDownloaded((prev) => ({ ...prev, [track]: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al descargar la pista.");
    } finally {
      setDownloading((prev) => ({ ...prev, [track]: false }));
    }
  };

  const handleReset = () => {
    setFile(null);
    setJobId(null);
    setStatus("idle");
    setMessage("");
    setError(null);
    setDownloaded({ instrumental: false, vocals: false });
    setDownloading({ instrumental: false, vocals: false });
  };

  return (
    <main className="relative min-h-screen overflow-hidden bg-obsidian text-ink">
      <div className="grid-backdrop pointer-events-none absolute inset-0" />
      <div className="pointer-events-none absolute left-1/2 top-[-20rem] h-[38rem] w-[38rem] -translate-x-1/2 rounded-full bg-emerald-deep/25 blur-[130px]" />

      <div className="relative mx-auto flex min-h-screen max-w-5xl flex-col px-5 py-8 sm:px-8">
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="glow-emerald flex h-10 w-10 items-center justify-center rounded-xl border border-panel-border bg-emerald-deep">
              <AudioLines size={20} className="text-emerald-light" />
            </span>
            <div>
              <p className="text-base font-semibold tracking-tight">removerAudioAI</p>
              <p className="text-xs text-ink-muted">Estudio de separación con IA</p>
            </div>
          </div>
          <span className="hidden items-center gap-2 rounded-full border border-panel-border bg-panel px-3 py-1.5 text-xs text-ink-muted sm:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-bright animate-pulse-soft" />
            100% gratis · Sin registro
          </span>
        </header>

        <section className="mt-14 text-center sm:mt-20">
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-deep bg-emerald-deep/20 px-4 py-1.5 text-xs font-medium text-emerald-light">
            <Sparkles size={14} /> Separación profesional en segundos
          </span>
          <h1 className="mx-auto mt-5 max-w-3xl text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
            Quita la voz de cualquier canción,
            <span className="text-emerald-bright"> sin complicaciones.</span>
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base text-ink-muted">
            Sube audio o vídeo, elige el formato y descarga la instrumental y la voz por
            separado. Tus archivos se eliminan automáticamente.
          </p>
        </section>

        <div className="mt-10 grid gap-6 lg:grid-cols-5">
          <section className="rounded-2xl border border-panel-border bg-panel p-6 lg:col-span-3">
            <div className="mb-5 flex items-center gap-2">
              <UploadCloud size={18} className="text-emerald-bright" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                1. Sube tu archivo
              </h2>
            </div>

            <input
              id="audio-file"
              type="file"
              accept="audio/*,video/*"
              className="hidden"
              onChange={(event) => handleFile(event.target.files?.[0] ?? null)}
            />

            {!file ? (
              <label
                htmlFor="audio-file"
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setIsDragging(false);
                  handleFile(event.dataTransfer.files?.[0] ?? null);
                }}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
                  isDragging
                    ? "border-emerald-bright bg-emerald-deep/20"
                    : "border-panel-border bg-obsidian/60 hover:border-emerald-deep"
                }`}
              >
                <span className="glow-emerald mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-panel-border bg-emerald-deep">
                  <UploadCloud size={22} className="text-emerald-light" />
                </span>
                <span className="text-sm font-medium text-ink">
                  Arrastra tu archivo aquí o haz clic para buscar
                </span>
                <span className="mt-2 text-xs text-ink-muted">
                  MP3, WAV, FLAC, OGG, M4A, MP4, MKV, WEBM... · Máx. 40 MB
                </span>
              </label>
            ) : (
              <div className="flex items-center gap-4 rounded-xl border border-panel-border bg-obsidian/60 p-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-emerald-deep/30">
                  <AudioLines size={20} className="text-emerald-light" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">{file.name}</p>
                  <p className="text-xs text-ink-muted">{humanSize(file.size)}</p>
                </div>
                {!jobId && !busy && (
                  <button
                    type="button"
                    onClick={handleReset}
                    className="text-xs text-ink-muted underline-offset-4 hover:text-emerald-light hover:underline"
                  >
                    Cambiar
                  </button>
                )}
              </div>
            )}

            <div className="mt-6">
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                2. Formato de salida
              </p>
              <div className="flex flex-wrap gap-2">
                {FORMATS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    disabled={busy}
                    onClick={() => setFormat(option)}
                    aria-pressed={format === option}
                    className={`rounded-lg border px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                      format === option
                        ? "glow-emerald border-emerald-bright bg-emerald-deep text-ink"
                        : "border-panel-border bg-obsidian/60 text-ink-muted hover:border-emerald-deep hover:text-ink"
                    }`}
                  >
                    {option.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {error && (
              <div className="mt-5 flex items-start gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
                <AlertTriangle size={17} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {!jobId && (
              <button
                type="button"
                onClick={handleUpload}
                disabled={!file || busy}
                className="glow-emerald mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-deep px-5 py-3.5 text-sm font-semibold text-ink transition-colors hover:bg-emerald-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isUploading ? (
                  <>
                    <LoaderCircle size={18} className="animate-spin" /> Subiendo archivo...
                  </>
                ) : (
                  <>
                    <Sparkles size={18} /> Separar audio con IA
                  </>
                )}
              </button>
            )}
          </section>

          <aside className="flex flex-col gap-4 rounded-2xl border border-panel-border bg-panel p-6 lg:col-span-2">
            <div className="flex items-center gap-2">
              <ShieldCheck size={18} className="text-emerald-bright" />
              <h2 className="text-sm font-semibold uppercase tracking-wider text-ink-muted">
                Privacidad primero
              </h2>
            </div>
            <ul className="space-y-3 text-sm text-ink-muted">
              <li className="flex gap-2">
                <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-bright" />
                Sin base de datos: el estado solo vive en memoria.
              </li>
              <li className="flex gap-2">
                <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-bright" />
                Cada pista se borra en cuanto la descargas.
              </li>
              <li className="flex gap-2">
                <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-bright" />
                Lo que no descargues caduca en 15 minutos.
              </li>
            </ul>
            <div className="mt-auto rounded-xl border border-panel-border bg-obsidian/60 p-4">
              <p className="text-xs font-medium text-emerald-light">Cola de procesamiento</p>
              <p className="mt-1 text-xs text-ink-muted">
                Se procesa un archivo a la vez para garantizar la calidad y velocidad del
                modelo en CPU.
              </p>
            </div>
          </aside>
        </div>

        {jobId && (status === "queued" || status === "processing" || status === "failed") && (
          <section className="mt-6">
            <StatusIndicator status={status} message={message} />
            {status === "failed" && (
              <button
                type="button"
                onClick={handleReset}
                className="mt-4 inline-flex items-center gap-2 rounded-lg border border-panel-border bg-panel px-4 py-2.5 text-sm font-medium text-ink hover:border-emerald-deep"
              >
                <RotateCcw size={16} /> Procesar otro archivo
              </button>
            )}
          </section>
        )}

        {status === "completed" && (
          <section className="mt-6 space-y-5">
            <StatusIndicator status={status} message={message} />

            <div
              className="flex items-start gap-3 rounded-xl border border-emerald-deep bg-emerald-deep/15 p-4"
              role="alert"
            >
              <ShieldCheck size={20} className="mt-0.5 shrink-0 text-emerald-light" />
              <p className="text-sm leading-relaxed text-ink">
                <strong className="font-semibold text-emerald-light">
                  Aviso de privacidad y optimización:
                </strong>{" "}
                No almacenamos tus audios. Una vez que descargues una pista, se eliminará
                automáticamente del servidor. Si no la descargas, caducará en 15 minutos.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              {TRACKS.map(({ key, title, description, icon: Icon }) => (
                <div
                  key={key}
                  className="glow-emerald rounded-2xl border border-panel-border bg-panel p-5"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-deep">
                      <Icon size={19} className="text-emerald-light" />
                    </span>
                    <div>
                      <h3 className="text-base font-semibold text-ink">{title}</h3>
                      <p className="text-xs text-ink-muted">{description}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDownload(key)}
                    disabled={downloaded[key] || downloading[key]}
                    className={`mt-5 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold transition-colors ${
                      downloaded[key]
                        ? "cursor-not-allowed border border-panel-border bg-obsidian/60 text-ink-muted"
                        : "bg-emerald-deep text-ink hover:bg-emerald-hover"
                    }`}
                  >
                    {downloaded[key] ? (
                      <>
                        <CheckCircle2 size={17} className="text-emerald-bright" />
                        Descargado y eliminado
                      </>
                    ) : downloading[key] ? (
                      <>
                        <LoaderCircle size={17} className="animate-spin" /> Descargando...
                      </>
                    ) : (
                      <>
                        <Download size={17} /> Descargar {formatUsed.toUpperCase()}
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>

            <div className="text-center">
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-2 rounded-lg border border-panel-border bg-panel px-5 py-2.5 text-sm font-medium text-ink hover:border-emerald-deep hover:text-emerald-light"
              >
                <RotateCcw size={16} /> Procesar otro archivo
              </button>
            </div>
          </section>
        )}

        <footer className="mt-auto pt-16 text-center text-xs text-ink-muted/70">
          removerAudioAI · Separación con UVR-MDX-NET-Inst_HQ_3 · Sin almacenamiento permanente
        </footer>
      </div>
    </main>
  );
}
