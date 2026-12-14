import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { auth, account, guard, z, fail } from "./services/base";
import { orders, preview } from "./services/orders";
import { catalog, shop } from "./routes/catalog";
import { admin } from "./routes/admin";
export const app = express(),
  api = express.Router();
if (process.env.PROXY_HOPS)
  app.set("trust proxy", Number(process.env.PROXY_HOPS));
app.use(
  helmet(),
  express.json({ limit: "1mb" }),
  rateLimit({ windowMs: 60000, limit: 600 }),
);
app.use("/uploads", express.static("uploads"));
app.use("/api/v1", api);
api.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (
    req.method !== "GET" &&
    (req.headers.origin !== (process.env.ORIGIN || "http://localhost:5180") ||
      req.get("x-nexcart") !== "1")
  )
    return fail(403, "Origin rejected");
  next();
});
api.use("/auth", auth);
api.post("/coupons/validate", async (req, res) =>
  res.json(await preview(req.body)),
);
api.post("/payments/webhook", (_, res) =>
  res.status(404).json({ error: "Live payments disabled" }),
);
api.use(catalog, guard, account, shop, orders);
api.use("/admin", admin);
api.use(() => fail(404, "Not found"));
const errors: ErrorRequestHandler = (e, req, res, next) => {
  if (e instanceof z.ZodError)
    return void res
      .status(400)
      .json({ error: e.issues[0].path.join(".") + " " + e.issues[0].message });
  if (e.code === "P2025")
    return void res.status(404).json({ error: "Record unavailable" });
  if (["P2002", "P2003", "P2034"].includes(e.code))
    return void res
      .status(409)
      .json({ error: "Conflicting or duplicate record" });
  if (e.name === "MulterError")
    return void res.status(400).json({ error: "Image exceeds upload limits" });
  if (!e.status) console.error(e.name, e.code);
  res
    .status(e.status || 500)
    .json({ error: e.status && !e.type ? e.message : "Request failed" });
};
app.use(errors);
