import test from "node:test";
import assert from "node:assert/strict";
import { authValidation } from "./auth";
import { avatarUploadLimitKb, validateAvatarUploadFile } from "./avatar-upload";
import { i18n, interpolate } from "./i18n";

test("validateAvatarUploadFile rejects non-image mime type", () => {
  const error = validateAvatarUploadFile({
    type: "text/plain",
    size: 1024,
  });
  assert.equal(error, i18n.avatar.fileTypeError);
});

test("validateAvatarUploadFile rejects files larger than configured limit", () => {
  const error = validateAvatarUploadFile({
    type: "image/png",
    size: authValidation.customAvatarMaxBytes + 1,
  });
  assert.equal(
    error,
    interpolate(i18n.avatar.fileTooLarge, { maxKb: avatarUploadLimitKb })
  );
});

test("validateAvatarUploadFile accepts valid image files", () => {
  const error = validateAvatarUploadFile({
    type: "image/jpeg",
    size: authValidation.customAvatarMaxBytes,
  });
  assert.equal(error, null);
});
