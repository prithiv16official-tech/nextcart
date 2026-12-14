import { Prisma } from "@prisma/client";
import { db, Router, fail, z, email, qty } from "../services/base";
export const catalog = Router(),
  shop = Router();
export const include = {
  category: true,
  images: { orderBy: { displayOrder: "asc" as const } },
  reviews: {
    where: { isApproved: true },
    select: { rating: true, comment: true, createdAt: true },
  },
};
const visible = { isActive: true, category: { isActive: true } };
catalog.get("/health", async (_, res) => {
  await db.$queryRaw`SELECT 1`;
  res.json({ ok: true });
});
catalog.post("/newsletter", async (req, res) => {
  const mail = email.parse(req.body.email);
  await db.subscriber.upsert({
    where: { email: mail },
    create: { email: mail },
    update: {},
  });
  res.json({ ok: true });
});
catalog.get("/categories", async (_, res) =>
  res.json(
    await db.category.findMany({
      where: { isActive: true },
      include: {
        _count: { select: { products: { where: { isActive: true } } } },
      },
    }),
  ),
);
catalog.get("/categories/:slug", async (req, res) =>
  res.json(
    await db.category.findFirstOrThrow({
      where: { slug: req.params.slug, isActive: true },
    }),
  ),
);
catalog.get("/brands", async (_, res) =>
  res.json(
    (
      await db.product.findMany({
        where: visible,
        distinct: ["brand"],
        select: { brand: true },
      })
    ).map((x) => x.brand),
  ),
);
catalog.get(["/products", "/products/featured"], async (req, res) => {
  const {
    q,
    category,
    brand,
    min,
    max,
    rating,
    sort,
    page,
    limit,
    stock,
    offers,
  } = z
    .object({
      q: z.string().max(100).default(""),
      category: z.string().default(""),
      brand: z.string().default(""),
      min: z.coerce.number().default(0),
      max: z.coerce.number().default(1e12),
      rating: z.coerce.number().default(0),
      sort: z
        .enum(["low", "high", "new", "popular", "rating", "sold"])
        .default("new"),
      page: z.coerce.number().int().positive().max(100000).default(1),
      limit: z.coerce.number().int().min(1).max(60).default(12),
      stock: z.string().optional(),
      offers: z.string().optional(),
    })
    .parse(req.query);
  const order = {
    low: "price ASC",
    high: "price DESC",
    new: "added DESC",
    popular: "sold DESC",
    rating: "stars DESC",
    sold: "sold DESC",
  }[sort];
  const rows = await db.$queryRaw<
    { id: string; total: number }[]
  >`WITH matches AS (SELECT p.id,p."createdAt" added,p."sellingPrice" price,
COALESCE((SELECT avg(r.rating) FROM "Review" r WHERE r."productId"=p.id AND r."isApproved"),0) stars,
COALESCE((SELECT sum(i.quantity) FROM "OrderItem" i JOIN "Order" o ON o.id=i."orderId" WHERE i."productId"=p.id AND o."paymentStatus"='PAID' AND o."orderStatus" NOT IN ('RETURNED','CANCELLED')),0) sold
FROM "Product" p JOIN "Category" c ON p."categoryId"=c.id WHERE c."isActive" AND p."isActive" AND (NOT ${req.path.endsWith("featured")} OR p."isFeatured") AND (NOT ${stock === "true"} OR p."stockQuantity">0) AND (NOT ${offers === "true"} OR p."originalPrice">p."sellingPrice") AND (${!category} OR c.slug=${category}) AND (${!brand} OR p.brand=${brand}) AND p."sellingPrice" BETWEEN ${min} AND ${max} AND concat_ws(' ',p.name,p.brand,p.sku,p.tags,c.name) ILIKE ${"%" + q + "%"})
SELECT id,count(*) OVER()::int total FROM matches WHERE stars>=${rating} AND sold>=${sort === "sold" ? 1 : 0} ORDER BY ${Prisma.raw(order)},id LIMIT ${limit} OFFSET ${(page - 1) * limit}`;
  const items = await db.product.findMany({
    where: { id: { in: rows.map((x) => x.id) }, ...visible },
    include,
  });
  res.json({
    items: rows.map((r) => items.find((p) => p.id === r.id)).filter(Boolean),
    total: rows[0]?.total || 0,
    page,
  });
});
catalog.get("/products/:slug", async (req, res) =>
  res.json(
    await db.product.findFirstOrThrow({
      where: { slug: req.params.slug, ...visible },
      include,
    }),
  ),
);
catalog.get("/products/:id/reviews", async (req, res) =>
  res.json(
    await db.review.findMany({
      where: { productId: req.params.id, isApproved: true },
      select: include.reviews.select,
    }),
  ),
);
const review = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(1).max(1200),
});
shop.post("/products/:id/reviews", async (req, res) => {
  const productId = req.params.id,
    userId = res.locals.uid;
  if (
    !(await db.orderItem.findFirst({
      where: { productId, order: { userId, orderStatus: "DELIVERED" } },
    }))
  )
    return fail(403, "Delivered purchases only");
  res
    .status(201)
    .json(
      await db.review.create({
        data: { userId, productId, ...review.parse(req.body) },
      }),
    );
});
shop.patch("/reviews/:id", async (req, res) =>
  res.json(
    await db.review.update({
      where: { id: req.params.id, userId: res.locals.uid },
      data: { ...review.parse(req.body), isApproved: false },
    }),
  ),
);
shop.delete("/reviews/:id", async (req, res) =>
  res.json(
    await db.review.delete({
      where: { id: req.params.id, userId: res.locals.uid },
    }),
  ),
);
shop.get("/wishlist", async (_, res) =>
  res.json(
    (
      await db.wishlist.findMany({
        where: { userId: res.locals.uid },
        include: { product: { include } },
      })
    ).map((x) => x.product),
  ),
);
shop.post("/wishlist", async (req, res) => {
  const data = {
    userId: res.locals.uid,
    productId: z.uuid().parse(req.body.productId),
  };
  res.json(
    await db.wishlist.upsert({
      where: { userId_productId: data },
      create: data,
      update: {},
    }),
  );
});
shop.delete("/wishlist/:productId", async (req, res) =>
  res.json(
    await db.wishlist.deleteMany({
      where: { userId: res.locals.uid, productId: req.params.productId },
    }),
  ),
);
export const item = z.object({ productId: z.uuid(), quantity: qty });
shop.get("/cart", async (_, res) =>
  res.json(
    await db.cartItem.findMany({
      where: { cart: { userId: res.locals.uid } },
      include: { product: { include } },
      orderBy: { createdAt: "asc" },
    }),
  ),
);
shop.delete("/cart", async (_, res) =>
  res.json(
    await db.cartItem.deleteMany({
      where: { cart: { userId: res.locals.uid } },
    }),
  ),
);
shop.delete("/cart/items/:id", async (req, res) =>
  res.json(
    await db.cartItem.deleteMany({
      where: { cart: { userId: res.locals.uid }, productId: req.params.id },
    }),
  ),
);
shop.all(
  ["/cart/items", "/cart/items/:id", "/cart/merge"],
  async (req, res) => {
    const merge = req.path === "/cart/merge",
      patch = req.method === "PATCH";
    if (!patch && req.method !== "POST") return fail(405, "Invalid method");
    const entries = merge
      ? z.array(item).max(100).parse(req.body.items)
      : [
          item.parse(
            patch ? { ...req.body, productId: req.params.id } : req.body,
          ),
        ];
    const userId = res.locals.uid;
    const skipped: string[] = [];
    await db.$transaction(async (t) => {
      const { id: cartId } = await t.cart.upsert({
        where: { userId },
        create: { userId },
        update: { updatedAt: new Date() },
      });
      for (const { productId, quantity } of entries) {
        const p = await t.product.findFirst({
            where: { id: productId, ...visible },
          }),
          where = { cartId_productId: { cartId, productId } },
          old = await t.cartItem.findUnique({ where });
        let n = quantity + (patch ? 0 : old?.quantity || 0);
        if (!p || n > Math.min(999, p.stockQuantity)) {
          if (!merge) return fail(409, "Insufficient stock");
          skipped.push(productId);
          if (!p?.stockQuantity) continue;
          n = Math.min(999, p.stockQuantity);
        }
        await t.cartItem.upsert({
          where,
          create: { productId, quantity: n, cartId },
          update: { quantity: n },
        });
      }
    });
    res.json({ skipped });
  },
);
