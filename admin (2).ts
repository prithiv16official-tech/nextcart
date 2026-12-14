import { db, Router, z, str, fail, profile } from "../services/base";
import { transaction, transition, details } from "../services/orders";
import { include } from "./catalog";
import multer from "multer";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { Stage, Prisma } from "@prisma/client";
export const admin = Router();
admin.use((_, res, next) => {
  if (res.locals.user.role !== "ADMIN")
    return fail(403, "Administrator required");
  next();
});
const money = z.coerce.string().regex(/^\d{1,8}(\.\d{1,2})?$/),
  count = z.coerce.number().int().min(0).max(1000000),
  url = z.string().regex(/^(https:\/\/|\/(products|uploads)\/)/),
  slug = z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .max(150);
const category = z.object({
  name: str,
  slug,
  description: z.string().max(2000),
  imageUrl: url,
  isActive: z.boolean(),
});
const product = z
  .object({
    name: str,
    categoryId: z.uuid(),
    slug,
    sku: str,
    brand: str,
    description: z.string().max(8000),
    originalPrice: money,
    sellingPrice: money,
    stockQuantity: count,
    lowStockThreshold: count,
    specifications: z.record(z.string(), z.string()),
    tags: z.array(str),
    isActive: z.boolean(),
    isFeatured: z.boolean(),
    images: z.array(url).min(1).max(10),
  })
  .refine(
    (p) => +p.originalPrice >= +p.sellingPrice && +p.sellingPrice > 0,
    "Invalid prices",
  );
const coupon = z
  .object({
    code: str.max(40).toUpperCase(),
    discountType: z.enum(["PERCENT", "FIXED"]),
    discountValue: money,
    minimumOrderAmount: money,
    maximumDiscount: money,
    usageLimit: count.positive(),
    expiresAt: z.coerce.date(),
    isActive: z.boolean(),
  })
  .refine(
    (c) => c.discountType === "FIXED" || +c.discountValue <= 100,
    "Percentage exceeds 100",
  );
admin.post(
  "/upload",
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  }).single("image"),
  async (req, res) => {
    const file = req.file;
    if (!file) return fail(400, "Image required");
    const img = sharp(file.buffer, { limitInputPixels: 24000000 });
    const meta = await img.metadata().catch(() => null);
    if (!meta || !["png", "jpeg", "webp"].includes(meta.format))
      return fail(400, "Choose JPEG, PNG or WebP");
    const data = await img
        .rotate()
        .resize({ width: 1600, withoutEnlargement: true })
        .webp()
        .toBuffer(),
      name = randomUUID() + ".webp";
    const {
      SUPABASE_URL: host,
      SUPABASE_SERVICE_ROLE_KEY: secret,
      STORAGE_BUCKET: bucket = "products",
    } = process.env;
    if (host && secret) {
      const base = host + "/storage/v1/object",
        path = "/" + bucket + "/" + name;
      const r = await fetch(base + path, {
        method: "POST",
        body: new Uint8Array(data),
        headers: {
          authorization: "Bearer " + secret,
          apikey: secret,
          "Content-Type": "image/webp",
        },
      });
      if (!r.ok) return fail(502, "Storage upload failed");
      res.json({ url: base + "/public" + path });
    } else {
      if (process.env.NODE_ENV === "production")
        return fail(503, "Configure storage");
      await mkdir("uploads", { recursive: true });
      await writeFile("uploads/" + name, data);
      res.json({ url: "/uploads/" + name });
    }
  },
);
admin.get("/categories", async (_, res) =>
  res.json(
    await db.category.findMany({
      include: { _count: { select: { products: true } } },
    }),
  ),
);
admin.post("/categories", async (req, res) =>
  res
    .status(201)
    .json(await db.category.create({ data: category.parse(req.body) })),
);
admin.patch("/categories/:id", async (req, res) =>
  res.json(
    await db.category.update({
      where: { id: req.params.id },
      data: category.partial().parse(req.body),
    }),
  ),
);
admin.delete("/categories/:id", async (req, res) =>
  res.json(
    await db.category.update({
      where: { id: req.params.id },
      data: { isActive: false },
    }),
  ),
);
admin.get("/coupons", async (_, res) =>
  res.json(
    await db.coupon.findMany({
      include: { _count: { select: { redemptions: true } } },
    }),
  ),
);
admin.post("/coupons", async (req, res) =>
  res
    .status(201)
    .json(await db.coupon.create({ data: coupon.parse(req.body) })),
);
admin.patch("/coupons/:id", async (req, res) =>
  res.json(
    await db.coupon.update({
      where: { id: req.params.id },
      data: coupon.parse(req.body),
    }),
  ),
);
admin.delete("/coupons/:id", async (req, res) =>
  res.json(
    await db.coupon.update({
      where: { id: req.params.id },
      data: { isActive: false },
    }),
  ),
);
admin.get("/products", async (req, res) => {
  const { page, limit, q, categoryId, sort } = z
    .object({
      page: z.coerce.number().int().positive().default(1),
      limit: z.coerce.number().int().positive().max(100).default(12),
      q: z.string().default(""),
      categoryId: z.string().optional(),
      sort: z
        .enum(["name", "stockQuantity", "sellingPrice", "createdAt"])
        .default("name"),
    })
    .parse(req.query);
  const where: Prisma.ProductWhereInput = {
    categoryId: categoryId || undefined,
    OR: ["name", "brand", "sku"].map((k) => ({
      [k]: { contains: q, mode: "insensitive" },
    })),
  };
  res.json({
    total: await db.product.count({ where }),
    items: await db.product.findMany({
      where,
      include,
      take: limit,
      skip: (page - 1) * limit,
      orderBy: [
        { [sort]: sort === "createdAt" ? "desc" : "asc" },
        { id: "asc" },
      ],
    }),
  });
});
async function save(
  t: Prisma.TransactionClient,
  data: unknown,
  actor: string,
  id?: string,
) {
  const { images, ...p } = product.parse(data),
    old = id ? await t.product.findUniqueOrThrow({ where: { id } }) : null;
  const create = images.map((imageUrl, displayOrder) => ({
    imageUrl,
    displayOrder,
    altText: p.name,
  }));
  const delta = p.stockQuantity - (old?.stockQuantity || 0);
  const row = id
    ? await t.product.update({
        where: { id },
        data: { ...p, images: { deleteMany: {}, create } },
      })
    : await t.product.create({ data: { ...p, images: { create } } });
  if (delta)
    await t.inventoryMovement.create({
      data: {
        productId: row.id,
        updatedBy: actor,
        quantityChange: delta,
        reason: "Catalog update",
      },
    });
  return row;
}
admin.post("/products", async (req, res) =>
  res
    .status(201)
    .json(await transaction((t) => save(t, req.body, res.locals.uid))),
);
admin.post("/products/import", async (req, res) =>
  res.json(
    await transaction(async (t) => {
      const rows = z.array(product).max(100).parse(req.body);
      for (const p of rows)
        await save(
          t,
          p,
          res.locals.uid,
          (await t.product.findUnique({ where: { sku: p.sku } }))?.id,
        );
      return { count: rows.length };
    }),
  ),
);
admin.patch("/products/bulk", async (req, res) => {
  const { ids, isActive } = z
    .object({ ids: z.array(z.uuid()), isActive: z.boolean() })
    .parse(req.body);
  res.json(
    await db.product.updateMany({
      where: { id: { in: ids } },
      data: { isActive },
    }),
  );
});
admin.patch("/products/:id", async (req, res) =>
  res.json(
    await transaction(async (t) => {
      const old = await t.product.findUniqueOrThrow({
        where: { id: req.params.id },
        include,
      });
      if (
        req.body.updatedAt &&
        req.body.updatedAt !== old.updatedAt.toISOString()
      )
        return fail(409, "Inventory changed. Reload before saving.");
      return save(
        t,
        { ...old, images: old.images.map((x) => x.imageUrl), ...req.body },
        res.locals.uid,
        old.id,
      );
    }),
  ),
);
admin.delete("/products/:id", async (req, res) =>
  res.json(
    await db.product.update({
      where: { id: req.params.id },
      data: { isActive: false },
    }),
  ),
);
admin.get("/inventory", async (_, res) =>
  res.json(
    await db.product.findMany({
      include: { movements: { orderBy: { createdAt: "desc" } } },
      orderBy: { stockQuantity: "asc" },
    }),
  ),
);
admin.post("/inventory/adjust", async (req, res) => {
  const { productId, quantityChange, reason } = z
    .object({
      productId: z.uuid(),
      quantityChange: z
        .number()
        .int()
        .min(-100000)
        .max(100000)
        .refine((x) => !!x),
      reason: str,
    })
    .parse(req.body);
  res.json(
    await db.product.update({
      where: { id: productId, stockQuantity: { gte: -quantityChange } },
      data: {
        stockQuantity: { increment: quantityChange },
        movements: {
          create: { quantityChange, reason, updatedBy: res.locals.uid },
        },
      },
    }),
  );
});
admin.get("/orders", async (_, res) =>
  res.json(
    await db.order.findMany({
      include: { ...details, user: { select: profile } },
      orderBy: { createdAt: "desc" },
    }),
  ),
);
admin.patch("/orders/:id/status", async (req, res) => {
  const { status, trackingNumber } = z
    .object({
      status: z.nativeEnum(Stage),
      trackingNumber: z.string().max(100).optional(),
    })
    .parse(req.body);
  res.json(
    await transaction((t) =>
      transition(t, req.params.id, res.locals.uid, status, trackingNumber),
    ),
  );
});
admin.get("/customers", async (_, res) =>
  res.json(
    await db.user.findMany({
      where: { role: "CUSTOMER" },
      select: { ...profile, orders: { include: details } },
    }),
  ),
);
admin.patch("/customers/:id/status", async (req, res) => {
  const isActive = z.boolean().parse(req.body.isActive);
  res.json(
    await db.user.update({
      where: {
        id: req.params.id,
        role: "CUSTOMER",
        NOT: { email: { endsWith: "@deleted.invalid" } },
      },
      data: { isActive, ...(!isActive && { tokens: { deleteMany: {} } }) },
      select: profile,
    }),
  );
});
admin.get("/reviews", async (_, res) =>
  res.json(await db.review.findMany({ include: { product: true } })),
);
admin.patch("/reviews/:id", async (req, res) =>
  res.json(
    await db.review.update({
      where: { id: req.params.id },
      data: { isApproved: z.boolean().parse(req.body.isApproved) },
    }),
  ),
);
admin.get(["/dashboard", "/analytics"], async (_, res) => {
  const [orders, customers, products] = await Promise.all([
    db.order.findMany({
      include: {
        items: {
          include: {
            product: { select: { category: { select: { name: true } } } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    db.user.findMany({
      where: { role: "CUSTOMER" },
      select: { createdAt: true },
    }),
    db.product.findMany({
      select: { name: true, stockQuantity: true, lowStockThreshold: true },
    }),
  ]);
  const paid = orders.filter(
    (o) =>
      o.paymentStatus === "PAID" &&
      !["CANCELLED", "RETURNED"].includes(o.orderStatus),
  );
  const revenue = paid.reduce(
    (s, o) => s.plus(o.totalAmount),
    new Prisma.Decimal(0),
  );
  res.json({
    orders,
    customers,
    products,
    revenue,
    average: paid.length ? revenue.div(paid.length).toFixed(2) : 0,
  });
});
