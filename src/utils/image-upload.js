import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import sharp from "sharp";
import {
  resolveFolder,
  resolveStoragePath,
  toPublicPath,
  uploadsRoot,
} from "../config/storage.config.js";

export const slugify = (value = "image") => {
  const slug = String(value)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\w-]/g, "");

  return slug || "image";
};

/**
 * Size for a product's main picture: the whole image, never cropped, at most
 * 1000 wide and 1500 tall (a book cover's 2:3 at the largest size the storefront
 * shows), never enlarged. It used to be squeezed into a 500x500 square with
 * fit "cover", which cut the top and bottom off every book cover.
 */
export const PRODUCT_IMAGE_SIZE = Object.freeze({
  width: 1000,
  height: 1500,
  fit: "inside",
  withoutEnlargement: true,
});

/**
 * Resize to webp and write under uploads/<folder>/.
 *
 * Returns `{ image, public_id }`. Both fields hold the same relative path
 * (`/uploads/products/x.webp`); `public_id` is a historical field name kept
 * only because five schemas and the delete path already reference it.
 */
export const saveImageAsset = async ({
  file,
  folder = "products",
  name = "image",
  width = 500,
  height = 500,
  fit = "cover",
  withoutEnlargement = false,
  quality = 80,
}) => {
  if (!file) return null;

  const slug = slugify(name);
  // The random part keeps two pictures with the same name saved in the same
  // millisecond (a bulk import copies several at once) from overwriting each other.
  const fileName = `${slug}-${Date.now()}-${randomBytes(3).toString("hex")}.webp`;
  const publicPath = toPublicPath(folder, fileName);
  const absolutePath = join(uploadsRoot, resolveFolder(folder), fileName);

  const processedImage = await sharp(file.buffer)
    .resize(width, height, { fit, withoutEnlargement })
    .webp({ quality })
    .toBuffer();

  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, processedImage);

  return {
    image: publicPath,
    public_id: publicPath,
  };
};

/**
 * Delete a stored asset. Accepts the relative path written by saveImageAsset;
 * a legacy value from before images moved to local disk resolves to no file on
 * disk and is ignored rather than treated as an error.
 */
export const deleteImageAsset = async (storedPath) => {
  const absolutePath = resolveStoragePath(storedPath);
  if (!absolutePath) return;

  try {
    await unlink(absolutePath);
  } catch (error) {
    if (error.code === "ENOENT") return;
    console.error("Local image cleanup failed:", error.message);
  }
};
