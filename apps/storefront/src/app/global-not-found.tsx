import Link from "next/link";
import type { Metadata } from "next";
import "../styles/tokens.css";
import "../styles/globals.css";

export const metadata: Metadata = {
  title: "Pagina nu există — 3D Print Studio",
  description: "Pagina căutată nu există.",
};

export default function GlobalNotFound() {
  return (
    <html lang="ro" data-scroll-behavior="smooth">
      <body>
        <main className="section">
          <div className="container page-hero__inner">
            <p className="section-label">404</p>
            <h1 className="page-hero__title">Pagina nu există.</h1>
            <p className="page-hero__intro">
              Linkul poate fi vechi sau pagina a fost mutată.
            </p>
            <Link className="btn btn--dark" href="/ro" style={{ marginTop: 28 }}>
              Înapoi acasă
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}
