import type { Metadata, Viewport } from "next";
import { APP_NAME, TAGLINE, pageTitle } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  title: pageTitle(),
  description: TAGLINE,
  applicationName: APP_NAME,
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
