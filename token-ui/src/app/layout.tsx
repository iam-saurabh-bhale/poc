import type { Metadata } from "next";
import Nav from "@/components/Nav";
import "./globals.css";

export const metadata: Metadata = {
  title: "Agent Observability Dashboard",
  description: "Credential vault, gateway, and observability for AI agent calls",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Nav />
        <div className="shell">{children}</div>
      </body>
    </html>
  );
}
