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
    title: t("registerLabel"),
    description: t("registerIntro"),
    alternates: {
      canonical: `/${locale}/account/register`,
      languages: { ro: "/ro/account/register", en: "/en/account/register" },
    },
    robots: { index: false, follow: false },
  };
}

export default async function AccountRegisterPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Account" });

  return (
    <>
      <PageHero
        label={t("registerLabel")}
        title={t.rich("registerTitle", {
          em: (chunks) => <em className="serif">{chunks}</em>,
        })}
        intro={t("registerIntro")}
      />

      <section className="section section--flush">
        <div className="container">
          <div className="account-panel">
            <AuthForm
              mode="register"
              locale={locale}
              labels={{
                email: t("email"),
                password: t("password"),
                confirmPassword: t("confirmPassword"),
                firstName: t("firstName"),
                lastName: t("lastName"),
                submit: t("registerCta"),
                pending: t("registering"),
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
              {t("haveAccount")}{" "}
              <Link href="/account/login">{t("signInLink")}</Link>
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
