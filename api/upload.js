/* Mint a Vercel Blob client-upload token for one gift snapshot.
   The browser then PUTs the HTML straight to Blob, so a 5 MB+ page
   never has to pass through this function (which is capped at 4.5 MB). */
const { handleUpload } = require("@vercel/blob/client");

const GIFT_PATHNAME = /^gifts\/[A-Za-z0-9]{12}\.html$/;
const MAX_BYTES = 40 * 1024 * 1024;
const BLOB_API_VERSION = 13; // keep in sync with @vercel/blob

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method Not Allowed" });
    return;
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
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "upload token failed";
    res.status(400).json({ error: message });
  }
};
