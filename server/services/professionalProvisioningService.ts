import { storage } from "../storage";

export type ProvisioningInput = {
  kind: "agency" | "agent" | "network";
  email: string;
  name: string;
  surname: string;
  agencyName?: string;
  city?: string;
  networkName?: string;
};

export async function provisionProfessional(input: ProvisioningInput) {
  const email = input.email.trim().toLowerCase();
  const existing = await storage.getUserByEmail(email);
  if (existing) {
    const error = new Error("A professional account already exists for this email.");
    (error as Error & { code?: string }).code = "EMAIL_EXISTS";
    throw error;
  }

  return storage.provisionProfessional({ ...input, email });
}
