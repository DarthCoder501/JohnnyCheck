import { handleRatings, type Env } from "./ratings";

/**
 * `cache.put` throws unless the key is GET, and the URL is the only key.
 * https://developers.cloudflare.com/workers/runtime-apis/cache/
 */
function ratingsCacheKey(
  request: Request,
  body: string,
  cacheVersion: number,
): Request {
  const url = new URL(request.url);
  url.search = "";
  url.searchParams.set("cacheVersion", String(cacheVersion));
  url.searchParams.set("body", body);
  return new Request(url, { method: "GET" });
}

function coloCache(): Cache | null {
  try {
    return caches.default;
  } catch {
    return null;
  }
}

export async function handleCachedRatings(
  request: Request,
  env: Env,
): Promise<Response> {
  const cache = coloCache();
  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const key = cache && ratingsCacheKey(request, raw, env.cacheVersion);
  if (cache && key) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        console.log(
          JSON.stringify({
            event: "ratings_colo",
            hit: true,
            cacheVersion: env.cacheVersion,
          }),
        );
        return hit;
      }
    } catch {
      console.warn(JSON.stringify({ event: "colo_read_failed" }));
    }
  }

  // Reuse the serialized JSON for both outputs. Cloning a response tees
  // its stream and used to require decoding and validating our own JSON.
  const result = await handleRatings(raw, env);
  if (result instanceof Response) return result;
  const body = JSON.stringify(result);
  const response = new Response(body, {
    headers: { "content-type": "application/json" },
  });
  if (!cache || !key) return response;
  if (Object.values(result.results).some((r) => r.status === "unavailable")) {
    return response;
  }
  try {
    // workerd drops a 200 that has no Cache-Control, and put() still resolves. 7200s is the documented default for status 200.
    // https://developers.cloudflare.com/cache/how-to/configure-cache-status-code/
    const stored = new Response(body, {
      status: response.status,
      headers: {
        "content-type": "application/json",
        "cache-control": "public, max-age=7200",
      },
    });
    await cache.put(key, stored);
  } catch {
    console.warn(JSON.stringify({ event: "colo_write_failed" }));
  }
  return response;
}
