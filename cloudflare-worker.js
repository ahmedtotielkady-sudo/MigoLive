export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const origin = String(env.MIGOLIVE_API_ORIGIN || "").trim().replace(/\/+$/, "");
      if (!origin) {
        return Response.json(
          { ok: false, message: "لم يتم ضبط عنوان خادم MigoLive في إعدادات Cloudflare" },
          { status: 503, headers: { "cache-control": "no-store" } }
        );
      }

      const target = new URL(origin + url.pathname + url.search);
      const headers = new Headers(request.headers);
      headers.delete("host");
      headers.delete("origin");
      headers.delete("referer");
      headers.set("x-forwarded-host", url.host);

      const init = {
        method: request.method,
        headers,
        redirect: "manual"
      };
      if (request.method !== "GET" && request.method !== "HEAD") {
        init.body = request.body;
      }
      const upstream = await fetch(new Request(target.toString(), init));
      const responseHeaders = new Headers(upstream.headers);
      responseHeaders.set("cache-control", "no-store");
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders
      });
    }

    return env.ASSETS.fetch(request);
  }
};
