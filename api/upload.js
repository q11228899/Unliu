/* Mint a Vercel Blob client-upload token for one gift snapshot.
   The browser then PUTs the HTML straight to Blob, so a 5 MB+ page
   never has to pass through this function (which is capped at 4.5 MB).

   Capacity guard: Hobby gives 1 GB of average monthly storage; going over
   suspends Blob for 30 days (no overage charge), so before issuing a token
   we evict the OLDEST gift snapshots once the store gets close to the cap.
   Only gifts/<12 chars>.html is ever touched - test blobs at the root and
   any other assets are left alone. Listing is an Advanced Operation (2k/mo
   free), so the check is throttled by time and by upload count. */
const { list, del } = require("@vercel/blob");
const { handleUpload } = require("@vercel/blob/client");

const GIFT_PATHNAME = /^gifts\/[A-Za-z0-9]{12}\.html$/;
const GIFT_PREFIX = "gifts/";
const MAX_BYTES = 40 * 1024 * 1024;
const BLOB_API_VERSION = 13; // keep in sync with @vercel/blob

const HIGH_WATER = 850 * 1024 * 1024; // start evicting at ~83% of 1 GB
const LOW_WATER = 700 * 1024 * 1024; // free ~150 MB in one pass
const MAX_DELETE_PER_RUN = 60; // ~150 MB at the current ~2.4 MB snapshot
const LIST_PAGE = 1000;
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const CHECK_EVERY_UPLOADS = 20;

let lastCheck = 0;
let uploadsSinceCheck = 0;

async function listGifts() {
  const blobs = [];
  let cursor;
  do {
    const page = await list({ prefix: GIFT_PREFIX, limit: LIST_PAGE, cursor });
    blobs.push.apply(blobs, page.blobs || []);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return blobs.filter(function (b) { return GIFT_PATHNAME.test(b.pathname); });
}

async function ensureCapacity() {
  const now = Date.now();
  if (now - lastCheck < CHECK_INTERVAL_MS && uploadsSinceCheck < CHECK_EVERY_UPLOADS) {
    return null;
  }
  lastCheck = now;
  uploadsSinceCheck = 0;

  const gifts = await listGifts();
  const usedBytes = gifts.reduce(function (n, b) { return n + (Number(b.size) || 0); }, 0);
  if (usedBytes < HIGH_WATER) {
    return { usedBytes: usedBytes, count: gifts.length, deleted: 0, freedBytes: 0 };
  }

  gifts.sort(function (a, b) { return new Date(a.uploadedAt) - new Date(b.uploadedAt); });
  let freed = 0;
  const victims = [];
  for (const b of gifts) {
    if (usedBytes - freed <= LOW_WATER || victims.length >= MAX_DELETE_PER_RUN) break;
    victims.push(b.pathname);
    freed += Number(b.size) || 0;
  }
  if (victims.length) await del(victims);
  return {
    usedBytes: usedBytes,
    count: gifts.length,
    deleted: victims.length,
    freedBytes: freed,
    remainingBytes: usedBytes - freed,
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }
  let cleanup = null;
  try {
    uploadsSinceCheck++;
    cleanup = await ensureCapacity();
    if (cleanup && cleanup.deleted) {
      console.log("[blob] evicted oldest gifts:", JSON.stringify(cleanup));
    }
  } catch (err) {
    /* never let housekeeping break gift creation */
    console.warn("[blob] capacity check failed:", err && err.message);
  }
  try {
    const body =
      typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const pathname =
      body && body.payload && typeof body.payload.pathname === "string"
        ? body.payload.pathname
        : "";
    if (!GIFT_PATHNAME.test(pathname)) {
      res.status(400).json({ error: "invalid pathname" });
      return;
    }

    const jsonResponse = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (p) => {
        if (!GIFT_PATHNAME.test(p)) throw new Error("invalid pathname");
        return {
          allowedContentTypes: ["text/html; charset=utf-8"],
          maximumSizeInBytes: MAX_BYTES,
          addRandomSuffix: false,
          allowOverwrite: false,
          cacheControlMaxAge: 31536000,
        };
      },
    });

    const clientToken = jsonResponse && jsonResponse.clientToken;
    if (!clientToken) {
      res.status(500).json({ error: "no client token" });
      return;
    }
    const storeId = String(clientToken).split("_")[3] || "";
    res.status(200).json({
      type: jsonResponse.type,
      clientToken,
      storeId,
      apiVersion: BLOB_API_VERSION,
      cleanup,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "upload token failed";
    res.status(400).json({ error: message });
  }
};
