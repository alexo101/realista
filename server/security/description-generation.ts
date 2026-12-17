import { z } from "zod";

function boundedNumber(max: number) {
  return z.preprocess(value => {
    if (value === "" || value == null) return undefined;
    return typeof value === "string" && /^\d{1,12}(?:\.\d{1,3})?$/.test(value) ? Number(value) : value;
  }, z.number().finite().min(0).max(max).optional());
}

export const descriptionInput = z.object({
  propertyType: z.string().trim().min(1).max(80),
  operationType: z.enum(["Venta", "Alquiler"]),
  neighborhood: z.string().trim().min(1).max(160),
  bedrooms: boundedNumber(1000),
  bathrooms: boundedNumber(1000),
  size: boundedNumber(10_000_000),
  price: boundedNumber(10_000_000_000),
  features: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
});

const windowMs = 60_000;
export function createDescriptionLimiter(limit = 5) {
  const windows = new Map<number, { expires: number; used: number }>();
  let nextCleanup = 0;
  return (userId: number, now = Date.now()) => {
    if (now >= nextCleanup) {
      windows.forEach((window, id) => {
        if (window.expires <= now) windows.delete(id);
      });
      nextCleanup = now + windowMs;
    }
    const window = windows.get(userId);
    if (!window || window.expires <= now) {
      windows.set(userId, { expires: now + windowMs, used: 1 });
      return 0;
    }
    if (window.used >= limit) return Math.ceil((window.expires - now) / 1000);
    window.used++;
    return 0;
  };
}
