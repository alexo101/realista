import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Link } from "wouter";
import { ClaimProfileSection } from "@/components/ClaimProfileSection";
import { Footer } from "@/components/Footer";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/language-context";

export default function RealistaPro() {
  const { t } = useLanguage();

  return (
    <main className="min-h-screen bg-gradient-to-b from-blue-50/70 via-white to-white pt-20">
      <section className="container mx-auto px-4 pt-12 text-center">
        <div className="mx-auto max-w-3xl">
          <span className="inline-flex items-center gap-2 rounded-full bg-green-100 px-4 py-1.5 text-sm font-semibold text-green-800">
            <CheckCircle2 className="h-4 w-4" />
            {t("claim.eyebrow")}
          </span>
          <h1 className="mt-5 text-3xl font-bold tracking-tight sm:text-5xl">
            {t("claim.title")}
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-muted-foreground">
            {t("claim.subtitle")}
          </p>
          <p className="mt-4 font-medium text-primary">
            {t("claim.free_notice")}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <a href="#reclamar-perfil">
              <Button>
                {t("claim.cta")}
                <ArrowRight className="ml-2 h-4 w-4" />
              </Button>
            </a>
            <Link href="/iniciar-sesion">
              <Button variant="outline">{t("claim.login_cta")}</Button>
            </Link>
          </div>
        </div>
      </section>

      <section className="container mx-auto px-4 pt-12">
        <div className="mx-auto grid max-w-4xl gap-4 md:grid-cols-3">
          {[
            t("claim.step1"),
            t("claim.step2"),
            t("claim.step3"),
          ].map((step, index) => (
            <div key={step} className="rounded-xl border bg-white p-5 shadow-sm">
              <p className="mb-2 text-sm font-semibold text-primary">{t("claim.step_prefix")} {index + 1}</p>
              <p className="text-sm text-muted-foreground">{step}</p>
            </div>
          ))}
        </div>
      </section>

      <ClaimProfileSection />
      <div className="pt-12">
        <Footer />
      </div>
    </main>
  );
}
