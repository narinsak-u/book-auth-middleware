import sharp from "sharp";

export const maxAvatarBytes = 2 * 1024 * 1024;

export async function normalizeAvatar(input: Buffer, type: string | undefined) {
  const format = input[0] === 0xff && input[1] === 0xd8 ? "jpeg"
    : input.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? "png"
    : input.toString("ascii", 0, 4) === "RIFF" && input.toString("ascii", 8, 12) === "WEBP" ? "webp"
    : undefined;
  if (!format || type !== `image/${format}`) return;
  const image = sharp(input, { limitInputPixels: 16_000_000, failOn: "warning" });
  const metadata = await image.metadata();
  if (metadata.format !== format || (metadata.pages ?? 1) !== 1) return;
  return image.autoOrient().resize(512, 512, { fit: "inside", withoutEnlargement: true }).webp().toBuffer();
}
