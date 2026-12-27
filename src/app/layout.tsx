import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'DellOS | NDR Recovery Workspace',
  description: 'Delivery exception workspace with simulated multilingual customer chat and mock TMS integration.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
