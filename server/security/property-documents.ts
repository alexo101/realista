export const maxDocumentBytes = 20 * 1024 * 1024;
export const maxPropertyDocuments = 30;
export const maxPendingDocuments = 10;

export function documentTypeFor(buffer: Buffer, declaredType: string) {
  if (declaredType === "application/pdf" && buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) return "pdf";
  if (declaredType === "image/png" && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (declaredType === "image/jpeg" && buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return "jpg";
  return undefined;
}
