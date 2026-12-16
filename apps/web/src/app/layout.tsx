import type { Metadata } from "next";
import { Host_Grotesk, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import "@/components/glaze/styles.css";
import { GlazePortalProvider } from "@/lib/glaze/portal";
import { Toaster } from "@/components/glaze/ui/toast";

const hostGrotesk = Host_Grotesk({
  subsets: ["latin"],
  variable: "--font-host-grotesk",
  weight: ["400", "500", "600"],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "Chirplet · Offline acoustic and SMS payments on Stellar",
  description:
    "Send non-custodial Stellar payments without internet via 1200/1800 Hz acoustic FSK chirps, shareable WAV audio notes, or a single 129-character SMS on Soroban v30.",
  openGraph: {
    title: "Chirplet · Sound-to-crypto payments on Stellar",
    description:
      "Turn 93-byte signed payment intents into 1200/1800 Hz audio chirps, shareable WAV cash notes, or single GSM SMS messages settled on Stellar Protocol 30.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Chirplet · Sound-to-crypto payments on Stellar",
    description:
      "Offline Ed25519 payment intents carried over acoustic FSK audio or one 129-character SMS on Soroban v30.",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="dark"
      className={`${hostGrotesk.variable} ${jetbrainsMono.variable}`}
    >
      <body className="glaze">
        <GlazePortalProvider>
          <div className="min-h-dvh bg-page text-text-1">{children}</div>
          <Toaster />
        </GlazePortalProvider>
      </body>
    </html>
  );
}
