import OpenAI from "openai";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { cache } from "../cache";
import { ObjectStorageService } from "../objectStorage";
import { properties, type Property } from "@shared/schema";
import { createPropertyContentCheck, screenPropertyContent, type ScreeningImage } from "./property-content-screening";

const validMimeTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

async function loadImage(path: string): Promise<ScreeningImage> {
  // Only read images belonging to this application's storage. Never fetch an
  // arbitrary URL supplied in a listing; that would permit server-side requests.
  const match = /^\/property-images\/([0-9a-f-]{36})$/i.exec(path);
  if (!match) throw new Error("Unsupported property image location");
  const file = await new ObjectStorageService().searchPublicObject(`property-images/${match[1]}`);
  if (!file) throw new Error("Property image not found");
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size);
  const mimeType = String(metadata.contentType || "");
  if (!size || size > 10 * 1024 * 1024 || !validMimeTypes.has(mimeType)) {
    throw new Error("Unsupported property image");
  }
  const [data] = await file.download();
  return { data, mimeType: mimeType as ScreeningImage["mimeType"] };
}

/** Apply a decision only to the exact saved revision that was checked. */
export async function runPropertyModeration(snapshot: Property): Promise<Property> {
  if (!snapshot.moderationRevision) throw new Error("Missing moderation revision");
  try {
    if (!snapshot.title || !snapshot.description) {
      throw new Error("Listing content required");
    }
    const images: ScreeningImage[] = [];
    for (const url of snapshot.imageUrls || []) images.push(await loadImage(url));
    const client = new OpenAI({
      apiKey: process.env.AI_INTEGRATIONS_OPENAI_API_KEY,
      baseURL: process.env.AI_INTEGRATIONS_OPENAI_BASE_URL,
      timeout: 45_000,
      maxRetries: 1,
    });
    const decision = await screenPropertyContent({
      title: snapshot.title,
      description: snapshot.description,
      images,
    }, createPropertyContentCheck(client));
    const [updated] = await db.update(properties).set({
      moderationStatus: decision.flagged ? "flagged" : "approved",
      moderationFlaggedItems: decision.flaggedItems,
      moderationReason: decision.flagged ? "possible_explicit_content" : null,
      moderationScanStartedAt: null,
      isActive: !decision.flagged && snapshot.moderationRequestedActive === true,
    }).where(and(eq(properties.uuid, snapshot.uuid), eq(properties.moderationRevision, snapshot.moderationRevision), eq(properties.moderationStatus, "scanning"))).returning();
    cache.clearPropertyCaches();
    return updated || (await db.query.properties.findFirst({ where: eq(properties.uuid, snapshot.uuid) }))!;
  } catch (error) {
    console.error("Property content screening failed:", error instanceof Error ? error.message : "unknown error");
    const [updated] = await db.update(properties).set({
      moderationStatus: "scan_error",
      moderationReason: "screening_unavailable",
      moderationScanStartedAt: null,
      isActive: false,
    }).where(and(eq(properties.uuid, snapshot.uuid), eq(properties.moderationRevision, snapshot.moderationRevision), eq(properties.moderationStatus, "scanning"))).returning();
    cache.clearPropertyCaches();
    return updated || (await db.query.properties.findFirst({ where: eq(properties.uuid, snapshot.uuid) }))!;
  }
}
