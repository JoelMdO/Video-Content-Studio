import type { Metadata } from "next";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import { HealthBanner } from "@/components/HealthBanner";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Content Studio",
  description: "Turn blog articles into Bookend-framed YouTube videos",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <header className="border-b border-stone-200 bg-white">
          <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-3">
            <Link href="/" className="font-semibold tracking-tight">
              Content Studio <span className="font-normal text-stone-400">· blog to video</span>
            </Link>
            <nav className="flex gap-1 text-sm">
              <Link href="/" className="btn-ghost">Projects</Link>
              <Link href="/settings" className="btn-ghost">Settings</Link>
            </nav>
          </div>
        </header>
        <HealthBanner />
        <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
