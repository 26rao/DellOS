import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DellOS | NDR Rescue',
  description: 'Multilingual AI NDR rescue agent, reliable TMS integration, and operations control tower for Dellivery.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
