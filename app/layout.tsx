import type { Metadata } from "next";
import { Bricolage_Grotesque, Hanken_Grotesk } from "next/font/google";
import "./globals.css";
import { I18nProvider } from "@/components/i18n";
import { catalogFor, getLocale } from "@/lib/i18n/server";

const display = Bricolage_Grotesque({ variable: "--font-display-face", subsets: ["latin"] });
const body = Hanken_Grotesk({ variable: "--font-body", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { template: "%s · Inboxmill", default: "Inboxmill" },
  description: "Open-source email, SMS and automation for online shops",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} className={`${display.variable} ${body.variable} h-full antialiased`}>
      <body className="h-full">
        <I18nProvider locale={locale} catalog={catalogFor(locale)}>
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
