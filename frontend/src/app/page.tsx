"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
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

const WAVE_HEIGHTS = [22, 38, 58, 76, 46, 66, 40, 28, 18];

/** Microanimación underdominada: solo cuando el sistema lo permite. */
function microAnimate(
  target: HTMLElement | null,
  keyframes: Keyframe[],
  duration = 320,
): void {
  if (!target || typeof target.animate !== "function") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  target.animate(keyframes, {
    duration,
    easing: "cubic-bezier(0.16, 1, 0.3, 1)",
  });
}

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

function Waveform({ active }: { active: boolean }) {
  return (
    <div className="flex h-20 items-center justify-center gap-1.5" aria-hidden="true">
      {WAVE_HEIGHTS.map((height, index) => (
        <span
          key={index}
          className={`w-1.5 rounded-full bg-emerald-bright/70 ${active ? "wave-bar" : ""}`}
          style={{
            height: `${height}%`,
            animationDelay: `${index * 70}ms`,
            opacity: active ? 0.9 : 0.35,
          }}
        />
      ))}
    </div>
  );
}

function StatusIndicator({ status, message }: { status: JobStatus; message: string }) {
  const waiting = status === "queued" || status === "processing";
  const Icon =
    status === "completed" ? CheckCircle2 : status === "failed" ? XCircle : LoaderCircle;

  return (
    <div
      className={`rounded-2xl border border-panel-border bg-panel/80 p-6 sm:p-7 ${
        status === "completed" ? "glow-emerald" : ""
      }`}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-4">
        <Icon
          size={26}
          className={`mt-0.5 shrink-0 ${
            status === "completed"
              ? "icon-pop text-emerald-light"
              : status === "failed"
                ? "text-red-400"
                : "animate-spin text-emerald-bright"
          }`}
        />
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-ink sm:text-lg">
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
          <p className="mt-1.5 text-sm text-ink-muted sm:text-base">{message}</p>
          {waiting && (
            <>
              <p className="mt-2 text-sm text-ink-muted/80">
                Esto puede tardar unos segundos. No cierres esta pestaña.
              </p>
              <div className="mt-5 h-1.5 overflow-hidden rounded-full bg-obsidian">
                <div
                  className="h-full origin-left rounded-full bg-emerald-bright transition-transform duration-700 ease-out"
                  style={{ transform: status === "processing" ? "scaleX(0.78)" : "scaleX(0.28)" }}
                />
              </div>
            </>
          )}
        </div>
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

  const statusRef = useRef<HTMLDivElement>(null);
  const downloadRefs = useRef<Record<TrackType, HTMLButtonElement | null>>({
    instrumental: null,
    vocals: null,
  });

  const busy = isUploading || status === "queued" || status === "processing";

  // La llegada del estado merece un momento authorship; el resto son transiciones CSS.
  useEffect(() => {
    if (status === "idle") return;
    microAnimate(
      statusRef.current,
      [
        { opacity: 0, transform: "translateY(12px)", filter: "blur(4px)" },
        { opacity: 1, transform: "translateY(0)", filter: "blur(0)" },
      ],
      380,
    );
  }, [status]);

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

  const selectFormat = (option: Format, event: MouseEvent<HTMLButtonElement>) => {
    setFormat(option);
    microAnimate(
      event.currentTarget,
      [{ transform: "scale(1)" }, { transform: "scale(1.06)" }, { transform: "scale(1)" }],
      260,
    );
  };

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
      link.download = `Remover-Audio-Web_${track}.${formatUsed}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      setDownloaded((prev) => ({ ...prev, [track]: true }));
      microAnimate(
        downloadRefs.current[track],
        [
          { transform: "scale(1)" },
          { transform: "scale(0.96)" },
          { transform: "scale(1.02)" },
          { transform: "scale(1)" },
        ],
        380,
      );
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
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[36rem] bg-[radial-gradient(ellipse_at_top,rgba(6,78,59,0.22),transparent_68%)]" />
      <div className="pointer-events-none absolute left-1/2 top-[-24rem] h-[44rem] w-[44rem] -translate-x-1/2 rounded-full bg-emerald-deep/20 blur-[140px]" />

      <div className="relative mx-auto max-w-7xl px-6 py-10 sm:px-10 lg:px-12">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <img
              src="/logo.svg"
              alt="Logo de Remover-Audio-Web"
              className="h-12 w-12 rounded-xl border border-panel-border shadow-glow sm:h-14 sm:w-14"
            />
            <div>
              <p className="text-lg font-semibold tracking-tight sm:text-xl">
                Remover-<span className="text-emerald-bright">Audio-Web</span>
              </p>
              <p className="text-sm text-ink-muted">Estudio de separación con IA</p>
            </div>
          </div>
          <span className="hidden items-center gap-2 rounded-full border border-panel-border bg-panel px-4 py-2 text-sm text-ink-muted sm:flex">
            <span className="h-2 w-2 rounded-full bg-emerald-bright animate-pulse-soft" />
            100% gratis · Sin registro
          </span>
        </header>

        <section className="mt-20 text-center sm:mt-28">
          <span className="inline-flex items-center gap-2 rounded-full border border-emerald-deep bg-emerald-deep/20 px-5 py-2 text-sm font-medium text-emerald-light">
            <Sparkles size={15} /> Separación profesional en segundos
          </span>
          <h1 className="mx-auto mt-7 max-w-5xl text-balance text-5xl font-semibold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl">
            Quita la voz de cualquier canción,
            <span className="text-emerald-bright"> sin complicaciones.</span>
          </h1>
          <p className="mx-auto mt-7 max-w-3xl text-lg leading-relaxed text-ink-muted sm:text-xl">
            Sube audio o vídeo, elige el formato y descarga la instrumental y la voz por
            separado. Tus archivos se eliminan automáticamente después de descargarlos.
          </p>
          <div className="mx-auto mt-10 max-w-md opacity-70">
            <Waveform active={busy} />
          </div>
        </section>

        <div className="mt-14 grid gap-7 lg:grid-cols-12">
          <section className="rounded-3xl border border-panel-border bg-panel p-8 sm:p-10 lg:col-span-7">
            <div className="mb-7 flex items-center gap-3">
              <UploadCloud size={22} className="text-emerald-bright" />
              <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-ink-muted">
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
                className={`relative flex min-h-64 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-8 py-16 text-center transition-all duration-300 sm:min-h-72 ${
                  isDragging
                    ? "border-emerald-bright bg-emerald-deep/20 shadow-glow"
                    : "border-panel-border bg-obsidian/60 hover:border-emerald-deep hover:bg-obsidian/80"
                }`}
              >
                {isDragging && (
                  <span className="dragging-ring pointer-events-none absolute inset-3 rounded-xl border border-emerald-bright/40" />
                )}
                <span className="glow-emerald mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-panel-border bg-emerald-deep transition-transform duration-300">
                  <UploadCloud
                    size={28}
                    className={`text-emerald-light transition-transform duration-300 ${isDragging ? "scale-110" : ""}`}
                  />
                </span>
                <span className="text-base font-medium text-ink sm:text-lg">
                  Arrastra tu archivo aquí o haz clic para buscar
                </span>
                <span className="mt-3 text-sm text-ink-muted">
                  MP3, WAV, FLAC, OGG, M4A, MP4, MKV, WEBM... · Máx. 40 MB
                </span>
              </label>
            ) : (
              <div className="flex items-center gap-5 rounded-2xl border border-panel-border bg-obsidian/60 p-5">
                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-emerald-deep/30">
                  <AudioLines size={24} className="text-emerald-light" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-base font-medium text-ink">{file.name}</p>
                  <p className="mt-1 text-sm text-ink-muted">{humanSize(file.size)}</p>
                </div>
                {!jobId && !busy && (
                  <button
                    type="button"
                    onClick={handleReset}
                    className="text-sm text-ink-muted underline-offset-4 transition-colors hover:text-emerald-light hover:underline"
                  >
                    Cambiar
                  </button>
                )}
              </div>
            )}

            <div className="mt-9">
              <p className="mb-4 text-sm font-semibold uppercase tracking-[0.18em] text-ink-muted">
                2. Formato de salida
              </p>
              <div className="flex flex-wrap gap-3">
                {FORMATS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    disabled={busy}
                    onClick={(event) => selectFormat(option, event)}
                    aria-pressed={format === option}
                    className={`min-w-20 rounded-xl border px-5 py-3 text-sm font-semibold transition-all duration-200 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 ${
                      format === option
                        ? "glow-emerald scale-[1.03] border-emerald-bright bg-emerald-deep text-ink"
                        : "border-panel-border bg-obsidian/60 text-ink-muted hover:border-emerald-deep hover:text-ink"
                    }`}
                  >
                    {option.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {error && (
              <div className="mt-6 flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                <AlertTriangle size={18} className="mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {!jobId && (
              <button
                type="button"
                onClick={handleUpload}
                disabled={!file || busy}
                className="btn-primary glow-emerald mt-9 flex w-full items-center justify-center gap-3 rounded-xl bg-emerald-deep px-6 py-5 text-base font-semibold text-ink transition-all duration-300 hover:-translate-y-0.5 hover:bg-emerald-hover active:translate-y-0 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0"
              >
                {isUploading ? (
                  <>
                    <LoaderCircle size={20} className="animate-spin" /> Subiendo archivo...
                  </>
                ) : (
                  <>
                    <Sparkles size={20} /> Separar audio con IA
                  </>
                )}
              </button>
            )}
          </section>

          <aside className="flex flex-col justify-between gap-8 rounded-3xl border border-panel-border bg-panel p-8 sm:p-10 lg:col-span-5">
            <div>
              <div className="flex items-center gap-3">
                <ShieldCheck size={22} className="text-emerald-bright" />
                <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-ink-muted">
                  Privacidad primero
                </h2>
              </div>
              <ul className="mt-7 space-y-5">
                {[
                  "Sin base de datos: el estado solo vive en memoria.",
                  "Cada pista se borra en cuanto la descargas.",
                  "Lo que no descargues caduca en 15 minutos.",
                ].map((item) => (
                  <li key={item} className="flex gap-3 text-base text-ink-muted">
                    <CheckCircle2 size={18} className="mt-1 shrink-0 text-emerald-bright" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="border-t border-panel-border pt-7">
              <p className="text-sm font-semibold uppercase tracking-[0.18em] text-ink-muted">
                Cómo funciona
              </p>
              <ol className="mt-5 space-y-4">
                {[
                  ["Sube", "Audio o vídeo hasta 40 MB"],
                  ["Separa", "La IA aísla voz e instrumental"],
                  ["Descarga", "Ambas pistas en tu formato"],
                ].map(([step, detail]) => (
                  <li key={step} className="flex items-start gap-3.5">
                    <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-bright" />
                    <p className="text-sm text-ink-muted">
                      <strong className="font-semibold text-ink">{step}</strong> · {detail}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
            <div className="rounded-2xl border border-panel-border bg-obsidian/60 p-6">
              <p className="text-sm font-medium text-emerald-light">Cola de procesamiento</p>
              <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                Se procesa un archivo a la vez para garantizar la calidad y velocidad del
                modelo en CPU.
              </p>
            </div>
          </aside>
        </div>

        {jobId && (status === "queued" || status === "processing" || status === "failed") && (
          <section ref={statusRef} className="mt-8">
            <StatusIndicator status={status} message={message} />
            {status === "failed" && (
              <button
                type="button"
                onClick={handleReset}
                className="mt-5 inline-flex items-center gap-2 rounded-xl border border-panel-border bg-panel px-6 py-3 text-base font-medium text-ink transition-colors hover:border-emerald-deep"
              >
                <RotateCcw size={18} /> Procesar otro archivo
              </button>
            )}
          </section>
        )}

        {status === "completed" && (
          <section className="mt-8 space-y-7">
            <div ref={statusRef}>
              <StatusIndicator status={status} message={message} />
            </div>

            <div
              className="flex items-start gap-4 rounded-2xl border border-emerald-deep bg-emerald-deep/15 p-5 sm:p-6"
              role="alert"
            >
              <ShieldCheck size={22} className="mt-0.5 shrink-0 text-emerald-light" />
              <p className="text-sm leading-relaxed text-ink sm:text-base">
                <strong className="font-semibold text-emerald-light">
                  Aviso de privacidad y optimización:
                </strong>{" "}
                No almacenamos tus audios. Una vez que descargues una pista, se eliminará
                automáticamente del servidor. Si no la descargas, caducará en 15 minutos.
              </p>
            </div>

            <div className="grid gap-6 md:grid-cols-2">
              {TRACKS.map(({ key, title, description, icon: Icon }, index) => (
                <div
                  key={key}
                  className="glow-emerald rise-in rounded-3xl border border-panel-border bg-panel p-7 sm:p-8"
                  style={{ animationDelay: `${index * 110}ms` }}
                >
                  <div className="flex items-center gap-4">
                    <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-deep">
                      <Icon size={24} className="text-emerald-light" />
                    </span>
                    <div>
                      <h3 className="text-xl font-semibold text-ink">{title}</h3>
                      <p className="mt-1 text-sm text-ink-muted">{description}</p>
                    </div>
                  </div>
                  <button
                    ref={(node) => {
                      downloadRefs.current[key] = node;
                    }}
                    type="button"
                    onClick={() => handleDownload(key)}
                    disabled={downloaded[key] || downloading[key]}
                    className={`mt-7 flex w-full items-center justify-center gap-3 rounded-xl px-6 py-4 text-base font-semibold transition-all duration-200 active:scale-[0.98] ${
                      downloaded[key]
                        ? "cursor-not-allowed border border-panel-border bg-obsidian/60 text-ink-muted"
                        : "bg-emerald-deep text-ink hover:bg-emerald-hover"
                    }`}
                  >
                    {downloaded[key] ? (
                      <>
                        <CheckCircle2 size={19} className="icon-pop text-emerald-bright" />
                        Descargado y eliminado
                      </>
                    ) : downloading[key] ? (
                      <>
                        <LoaderCircle size={19} className="animate-spin" /> Descargando...
                      </>
                    ) : (
                      <>
                        <Download size={19} /> Descargar {formatUsed.toUpperCase()}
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
                className="inline-flex items-center gap-2 rounded-xl border border-panel-border bg-panel px-7 py-3.5 text-base font-medium text-ink transition-colors hover:border-emerald-deep hover:text-emerald-light"
              >
                <RotateCcw size={18} /> Procesar otro archivo
              </button>
            </div>
          </section>
        )}

        <footer className="mt-24 flex flex-col items-center justify-between gap-4 border-t border-panel-border pt-8 text-sm text-ink-muted/80 sm:flex-row">
          <span>Remover-Audio-Web · Separación con UVR-MDX-NET-Inst_HQ_3</span>
          <span>Sin almacenamiento permanente</span>
        </footer>
      </div>
    </main>
  );
}
