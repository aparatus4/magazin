import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AuthForm } from "@/components/account/auth-form";
import { PageHero } from "@/components/ui/page-hero";
import { Link } from "@/i18n/navigation";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Account" });

  return {
    title: t("signInLabel"),
    description: t("signInIntro"),
    alternates: {
      canonical: `/${locale}/account/login`,
      languages: { ro: "/ro/account/login", en: "/en/account/login" },
    },
    robots: { index: false, follow: false },
  };
}

/**
 * The page reads `?next=` to return a customer to the brief they started, which
 * makes it request-scoped: with `cacheComponents` a prerendered shell cannot read
 * search params, and blocking the prerender is the supported shape (the same
 * answer D-21 recorded for the payment return route).
 */
export const instant = false;

export default async function AccountSignInPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ next?: string }>;
}) {
  const { locale } = await params;
  const { next } = await searchParams;
  const t = await getTranslations({ locale, namespace: "Account" });

  return (
    <>
      <PageHero
        label={t("signInLabel")}
        title={t.rich("signInTitle", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("signInIntro")}
      />

      <section className="section section--flush">
        <div className="container">
          <div className="account-panel">
            <AuthForm
              mode="signIn"
              locale={locale}
              next={typeof next === "string" ? next : undefined}
              labels={{
                email: t("email"),
                password: t("password"),
                confirmPassword: t("confirmPassword"),
                firstName: t("firstName"),
                lastName: t("lastName"),
                submit: t("signInCta"),
                pending: t("signingIn"),
                passwordHint: t("passwordHint"),
                errors: {
                  errorInvalidCredentials: t("errorInvalidCredentials"),
                  errorEmailInUse: t("errorEmailInUse"),
                  errorInvalidInput: t("errorInvalidInput"),
                  errorUnavailable: t("errorUnavailable"),
                  errorGeneric: t("errorGeneric"),
                  errorPasswordMismatch: t("errorPasswordMismatch"),
                },
              }}
            />

            <p className="account-panel__switch">
              {t("noAccount")}{" "}
              <Link href="/account/register">{t("createAccount")}</Link>
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
