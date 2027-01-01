import type { Metadata } from "next";
import localFont from "next/font/local";
import { UpdatePrompt } from "@/components/UpdatePrompt";
import { ServiceWorkerRegister } from "@/components/offline/ServiceWorkerRegister";
import "./globals.css";

// Self-hosted so dev and builds never depend on reaching fonts.googleapis.com.
const geistSans = localFont({
  src: "./fonts/geist-latin.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
});

const geistMono = localFont({
  src: "./fonts/geist-mono-latin.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
});

export const metadata: Metadata = {
  // Every tab reads "UATH Tracker". The template has no %s on purpose, so the per-page
  // titles set in each page file (e.g. "Conversion") are ignored. To show them again, use
  // template: "%s · UATH Tracker".
  title: {
    default: "UATH Tracker",
    template: "UATH Tracker",
  },
  description: "Barcode tracking for hospital consumables",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
        <ServiceWorkerRegister />
        <UpdatePrompt />
      </body>
    </html>
  );
}
