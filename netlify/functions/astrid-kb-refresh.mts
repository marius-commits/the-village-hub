// Nightly: rebuild Astrid's page chunks. Price lines that changed are flagged
// for staff and are not written over the live copy. Dark until
// ASTRID_KB_REFRESH=true. Requires the 20261214120000_astrid_brain migration.

import L from "./_lib.js";
import Retrieve from "./_astrid_retrieve.js";

export default async function handler(): Promise<Response> {
  if (String(process.env.ASTRID_KB_REFRESH || "").toLowerCase() !== "true") {
    return new Response(JSON.stringify({ ok: true, skipped: "ASTRID_KB_REFRESH is not true" }));
  }
  try {
    const chunks = Retrieve.siteChunks();
    let flagged = 0;
    let saved = 0;
    for (const chunk of chunks) {
      const price = /R\s?\d/.test(chunk.content);
      if (price) {
        const prev = await L.selectRows("assistant_chunks", `source=eq.${encodeURIComponent(chunk.source)}&kind=eq.price&select=content&limit=1`);
        const old = prev && prev[0] && prev[0].content;
        if (old && old !== chunk.content) {
          await L.sb("/rest/v1/assistant_price_flags", {
            method: "POST",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ source: chunk.source, old_text: String(old).slice(0, 2000), new_text: chunk.content.slice(0, 2000), status: "pending" }),
          });
          flagged++;
          continue;
        }
      }
      await L.sb("/rest/v1/assistant_chunks?on_conflict=source", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ source: chunk.source + ":" + saved, url: chunk.url, title: chunk.title, content: chunk.content, kind: price ? "price" : "page", updated_at: new Date().toISOString() }),
      });
      saved++;
    }
    return new Response(JSON.stringify({ ok: true, saved, flagged }));
  } catch (err: any) {
    console.error("astrid-kb-refresh failed:", String(err && err.message || err).slice(0, 160));
    return new Response(JSON.stringify({ ok: false }));
  }
}

export const config = { schedule: "30 1 * * *" };
