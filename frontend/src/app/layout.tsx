import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "removerAudioAI | Separador de audio con IA",
  description:
    "Elimina las voces de cualquier audio o vídeo y descarga la pista instrumental y la voz. Gratis, privado y sin almacenamiento permanente.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
