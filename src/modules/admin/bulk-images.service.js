import { stat } from "node:fs/promises";
import Product from "../products/Product.model.js";
import { resolveStoragePath } from "../../config/storage.config.js";
import { PRODUCT_IMAGE_SIZE, deleteImageAsset, saveImageAsset } from "../../utils/image-upload.js";
import { RemoteImageError, fetchRemoteImage, remoteImageBaseName } from "../../utils/remote-image.js";

/** A picture link that lives on someone else's site (our own are /uploads/ paths). */
export const isExternalImageLink = (value) => /^https:\/\/\S+$/i.test(String(value || ""));

/**
 * Copies every linked picture to the shop's own storage, resized exactly like
 * an uploaded one. A link that cannot be copied is NOT an import failure: the
 * product keeps the link as it was (which is what the import always did), and
 * the link is reported back so the admin knows which covers still depend on
 * another site.
 *
 * The whole step shares one time budget. The import is a single request behind
 * nginx's 60 s proxy timeout, so a slow site must never be able to turn a good
 * import into a gateway error. Links not reached in time are reported, not
 * dropped.
 *
 * Returns { stored: Map<link, /uploads path>, failed: [{ link, reason }] }.
 */
export const localizeRemoteImages = async (
  links,
  { budgetMs = 30_000, concurrency = 4, fetchImage = fetchRemoteImage, saveImage = saveImageAsset } = {},
) => {
  const queue = [...new Set(links)];
  const stored = new Map();
  const failed = [];
  const deadline = Date.now() + budgetMs;

  const worker = async () => {
    while (queue.length > 0) {
      const link = queue.shift();
      const remaining = deadline - Date.now();
      if (remaining < 1_000) {
        failed.push({ link, reason: "there was not enough time to copy it during this import" });
        continue;
      }
      try {
        const buffer = await fetchImage(link, { timeoutMs: Math.min(15_000, remaining) });
        let saved;
        try {
          saved = await saveImage({
            file: { buffer },
            folder: "products",
            name: remoteImageBaseName(link),
            ...PRODUCT_IMAGE_SIZE,
            quality: 80,
          });
        } catch {
          throw new RemoteImageError("the link does not lead to a picture the shop can read");
        }
        stored.set(link, saved.image);
      } catch (error) {
        failed.push({
          link,
          reason: error instanceof RemoteImageError ? error.message : "the picture could not be copied",
        });
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return { stored, failed };
};

// Only files this import flow could have just written: product pictures,
// recently created. The age limit means a stray request can never delete an
// old picture that an order, an email or a cached page still points to, even
// if no product uses it any more.
const DISCARD_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const PRODUCT_UPLOAD_PATH = /^\/uploads\/products\/[\w.-]+$/;

/**
 * Deletes pictures from a bulk import that no product ended up using — the
 * upload went through, then the save failed or the admin gave up. A picture
 * that any product references is always kept, so calling this after a
 * partial save is safe.
 *
 * Returns the paths actually deleted.
 */
export const discardUnusedProductImages = async (paths, { now = Date.now() } = {}) => {
  const candidates = [...new Set((Array.isArray(paths) ? paths : []).map((path) => String(path || "").trim()))]
    .filter((path) => PRODUCT_UPLOAD_PATH.test(path));
  if (candidates.length === 0) return [];

  const users = await Product.find({ $or: [{ image: { $in: candidates } }, { images: { $in: candidates } }] })
    .select("image images")
    .lean();
  const inUse = new Set(users.flatMap((product) => [product.image, ...(product.images || [])]));

  const removed = [];
  for (const path of candidates) {
    if (inUse.has(path)) continue;
    const absolute = resolveStoragePath(path);
    if (!absolute) continue;
    try {
      const info = await stat(absolute);
      if (now - info.mtimeMs > DISCARD_MAX_AGE_MS) continue;
    } catch {
      continue; // already gone
    }
    await deleteImageAsset(path);
    removed.push(path);
  }
  return removed;
};
