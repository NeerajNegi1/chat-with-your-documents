import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DocChat: chat with your documents",
  description: "Upload your documents and ask questions. Every answer is cited.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-full bg-slate-50 text-slate-900">{children}</body>
    </html>
  );
}
