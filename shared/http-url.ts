import { z } from "zod";

export function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const url = value.trim();
  if (!/^https?:\/\//i.test(url)) return;
  try {
    const parsed = new URL(url);
    if (parsed.hostname && (parsed.protocol === "http:" || parsed.protocol === "https:")) return parsed.href;
  } catch {
    return;
  }
}

const optionalHttpUrl = z.string().trim().max(2048).refine(value => !value || !!httpUrl(value), {
  message: "Solo se permiten enlaces HTTP o HTTPS",
});

export const agencyLinkFields = {
  agencyWebsite: optionalHttpUrl.nullable().optional(),
  agencySocialMedia: z.record(optionalHttpUrl).nullable().optional(),
};
