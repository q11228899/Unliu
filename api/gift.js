/* Short link resolver: unliu.com/<12-char id> -> the public Blob page.
   The Blob host is discovered at runtime from head(), so nothing about
   the store is hard-coded here. */
const { head } = require("@vercel/blob");

const GIFT_ID = /^[A-Za-z0-9]{12}$/;

module.exports = async function handler(req, res) {
  const id = String((req.query && req.query.id) || "");
  if (!GIFT_ID.test(id)) {
    res.status(404).send("Not found");
    return;
  }
  try {
    const blob = await head("gifts/" + id + ".html");
    res.setHeader("Location", blob.url);
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=3600");
    res.status(302).end();
  } catch (err) {
    res.setHeader("Cache-Control", "no-store");
    res.status(404).send("Not found");
  }
};
