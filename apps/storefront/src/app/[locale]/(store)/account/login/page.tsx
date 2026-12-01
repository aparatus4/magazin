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

export default async function AccountSignInPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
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
