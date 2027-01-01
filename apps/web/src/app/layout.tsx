import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import '@/components/glaze/styles.css'
import { GlazePortalProvider } from '@/lib/glaze/portal'
import { Toaster } from '@/components/glaze/ui/toast'

const hostGrotesk = localFont({
  src: [
    { path: './fonts/HostGrotesk-Regular.ttf', weight: '400', style: 'normal' },
    { path: './fonts/HostGrotesk-Medium.ttf', weight: '500', style: 'normal' },
    {
      path: './fonts/HostGrotesk-SemiBold.ttf',
      weight: '600',
      style: 'normal',
    },
  ],
  variable: '--font-host-grotesk',
  display: 'swap',
})

const geistMono = localFont({
  src: [
    { path: './fonts/GeistMono-Medium.ttf', weight: '400', style: 'normal' },
    { path: './fonts/GeistMono-Medium.ttf', weight: '500', style: 'normal' },
    { path: './fonts/GeistMono-Medium.ttf', weight: '600', style: 'normal' },
  ],
  variable: '--font-geist-mono',
  display: 'swap',
})

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export const metadata: Metadata = {
  title: 'Chirplet · Offline acoustic and SMS payments on Stellar',
  description:
    'Send non-custodial Stellar payments without internet via 1200/1800 Hz acoustic FSK chirps with Reed-Solomon FEC, shareable WAV audio notes, or a single SMS on Soroban v30.',
  manifest: '/manifest.json',
  appleWebApp: {
    capable: true,
    title: 'Chirplet',
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/pwa/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/pwa/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/pwa/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: 'Chirplet · Sound-to-crypto payments on Stellar',
    description:
      'Turn 93-byte signed payment intents into RS(109,93) 1200/1800 Hz audio chirps, shareable WAV cash notes, or single GSM SMS messages settled on Stellar Protocol 30.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Chirplet · Sound-to-crypto payments on Stellar',
    description:
      'Offline Ed25519 payment intents with Reed-Solomon FEC, Two-Way Acoustic ACK, and atomic Soroban v30 batch settlement.',
  },
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html
      lang='en'
      data-theme='dark'
      className={`${hostGrotesk.variable} ${geistMono.variable}`}
    >
      <body className='glaze' suppressHydrationWarning>
        <GlazePortalProvider>
          <div className='min-h-dvh bg-page text-text-1'>{children}</div>
          <Toaster />
        </GlazePortalProvider>
      </body>
    </html>
  )
}
