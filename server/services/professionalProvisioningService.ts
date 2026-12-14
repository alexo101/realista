import { storage } from "../storage";
import { AGENCY_BUSINESS_TYPES, type AgencyBusinessType } from "@shared/schema";

export type ProvisioningInput = {
  kind: "agency" | "agent" | "network";
  email: string;
  name: string;
  surname: string;
  agencyName?: string;
  businessType?: AgencyBusinessType;
  city?: string;
  networkName?: string;
};

export async function provisionProfessional(input: ProvisioningInput) {
  if (input.kind === "agency" && !AGENCY_BUSINESS_TYPES.includes(input.businessType as AgencyBusinessType)) {
    const error = new Error("A valid business type is required for an agency.");
    (error as Error & { code?: string }).code = "BUSINESS_TYPE_REQUIRED";
    throw error;
  }
  if (input.kind !== "agency" && input.businessType !== undefined) {
    const error = new Error("Business type only applies to agencies.");
    (error as Error & { code?: string }).code = "BUSINESS_TYPE_NOT_ALLOWED";
    throw error;
  }
  const email = input.email.trim().toLowerCase();
  const existing = await storage.getUserByEmail(email);
  if (existing) {
    const error = new Error("A professional account already exists for this email.");
    (error as Error & { code?: string }).code = "EMAIL_EXISTS";
    throw error;
  }

  return storage.provisionProfessional({ ...input, email });
}
