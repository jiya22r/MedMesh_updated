import type { Metadata } from 'next';
import './globals.css';
export const metadata: Metadata = { title: 'MEDMESH — Connected care, clearly', description: 'Synthetic hackathon healthcare coordination demo' };
export default function RootLayout({ children }: { children: React.ReactNode }) { return <html lang="en"><body>{children}</body></html>; }
