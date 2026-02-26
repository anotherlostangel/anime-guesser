import { authValidation } from "./auth";
import { i18n, interpolate } from "./i18n";

export const avatarUploadLimitKb = Math.floor(
  authValidation.customAvatarMaxBytes / 1024
);

export function validateAvatarUploadFile(file: {
  type: string;
  size: number;
}): string | null {
  const mimeType = file.type.trim().toLowerCase();
  if (!mimeType.startsWith("image/")) {
    return i18n.avatar.fileTypeError;
  }

  if (file.size > authValidation.customAvatarMaxBytes) {
    return interpolate(i18n.avatar.fileTooLarge, {
      maxKb: avatarUploadLimitKb,
    });
  }

  return null;
}

export function readAvatarFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string" || result.trim().length === 0) {
        reject(new Error(i18n.avatar.fileReadError));
        return;
      }
      resolve(result.trim());
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error(i18n.avatar.fileReadError));
    };
    reader.readAsDataURL(file);
  });
}
