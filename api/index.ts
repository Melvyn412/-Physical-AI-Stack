import app from "../server.js";

export default function handler(req: any, res: any) {
  try {
    const parsed = new URL(req.url || "/", "http://localhost");
    const routeParam = parsed.searchParams.get("__route");
    if (routeParam) {
      parsed.searchParams.delete("__route");
      const isSeo = routeParam === "robots.txt" || routeParam === "sitemap.xml";
      const cleanPath = isSeo ? `/${routeParam}` : `/api/${routeParam.replace(/^\/+/, "")}`;
      const qs = parsed.searchParams.toString();
      req.url = qs ? `${cleanPath}?${qs}` : cleanPath;
    }
  } catch {
    // Keep original req.url if URL parsing fails
  }
  return app(req, res);
}
