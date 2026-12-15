import { Redirect } from "wouter";
import { useUser } from "@/contexts/user-context";
import { useLanguage } from "@/contexts/language-context";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const LANGUAGES = [
  { code: "es", label: "Español", flag: "🇪🇸" },
  { code: "en", label: "English", flag: "🇬🇧" },
  { code: "fr", label: "Français", flag: "🇫🇷" },
  { code: "it", label: "Italiano", flag: "🇮🇹" },
] as const;

export default function PreferencesPage() {
  const { user, isLoading } = useUser();
  const { language, setLanguage, t } = useLanguage();

  if (isLoading) {
    return <div className="min-h-screen bg-gray-50" aria-busy="true" />;
  }
  if (!user) return <Redirect to="/iniciar-sesion" />;

  return (
    <main className="min-h-screen bg-gray-50 px-4 pb-12 pt-24 sm:px-6">
      <div className="mx-auto max-w-3xl">
        <header className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight">{t("preferences.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("preferences.description")}</p>
        </header>

        <Card>
          <CardHeader>
            <CardTitle id="preferred-language-label" className="text-lg">{t("preferences.language")}</CardTitle>
            <CardDescription>{t("preferences.language_description")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Select
              value={language}
              onValueChange={(value) => setLanguage(value as (typeof LANGUAGES)[number]["code"])}
            >
              <SelectTrigger
                id="preferred-language"
                aria-labelledby="preferred-language-label"
                className="max-w-sm"
                data-testid="select-preferred-language"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LANGUAGES.map((item) => (
                  <SelectItem key={item.code} value={item.code}>
                    <span className="mr-2" aria-hidden="true">{item.flag}</span>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t("preferences.saved_locally")}</p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
