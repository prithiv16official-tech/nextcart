import { Prisma, Stage, type Pay } from "@prisma/client";
import { db, Router, fail, z, address, email } from "./base";
import { item } from "../routes/catalog";
import { randomUUID } from "node:crypto";
const D = Prisma.Decimal;
type Tx = Prisma.TransactionClient;
export const orders = Router(),
  details = {
    items: true,
    history: { orderBy: { createdAt: "asc" as const } },
    payment: true,
  };
const basket = z.object({
  items: z
    .array(item)
    .min(1)
    .max(100)
    .refine((a) => new Set(a.map((x) => x.productId)).size === a.length),
  code: z.string().trim().max(40).toUpperCase().default(""),
});
async function quote(t: Tx, b: z.infer<typeof basket>, lock = false) {
  let subtotal = new D(0),
    discount = new D(0);
  const items = [];
  for (const { productId, quantity } of [...b.items].sort((a, b) =>
    a.productId.localeCompare(b.productId),
  )) {
    if (lock)
      await t.$queryRaw`SELECT id FROM "Product" WHERE id=${productId} FOR UPDATE`;
    const p = await t.product.findFirst({
      where: { id: productId, isActive: true, category: { isActive: true } },
    });
    if (!p || quantity > p.stockQuantity)
      return fail(409, "Stock changed. Check your cart.");
    const amount = p.sellingPrice.mul(quantity);
    subtotal = subtotal.plus(amount);
    items.push({
      productId,
      quantity,
      unitPrice: p.sellingPrice,
      subtotal: amount,
      productNameSnapshot: p.name,
      skuSnapshot: p.sku,
    });
  }
  let couponId;
  if (b.code) {
    if (lock)
      await t.$queryRaw`SELECT id FROM "Coupon" WHERE code=${b.code} FOR UPDATE`;
    const c = await t.coupon.findUnique({
      where: { code: b.code },
      include: { _count: { select: { redemptions: true } } },
    });
    if (
      !c?.isActive ||
      c.expiresAt <= new Date() ||
      subtotal.lt(c.minimumOrderAmount) ||
      c._count.redemptions >= c.usageLimit
    )
      return fail(422, "Coupon unavailable for this order");
    discount = D.min(
      c.discountType === "PERCENT"
        ? subtotal.mul(c.discountValue).div(100)
        : c.discountValue,
      c.maximumDiscount,
      subtotal,
    ).toDecimalPlaces(2);
    couponId = c.id;
  }
  const shippingCharge = new D(subtotal.gte(999) ? 0 : 59);
  return {
    items,
    subtotal,
    discount,
    shippingCharge,
    totalAmount: subtotal.minus(discount).plus(shippingCharge),
    couponId,
  };
}
export async function transaction<T>(fn: (tx: Tx) => Promise<T>) {
  for (let i = 0; ; i++)
    try {
      return await db.$transaction(fn, {
        isolationLevel: "Serializable",
        timeout: 15000,
      });
    } catch (e) {
      if (
        i >= 3 ||
        !(e instanceof Prisma.PrismaClientKnownRequestError) ||
        (!["P2034", "P2002"].includes(e.code) &&
          !(
            e.code === "P2010" &&
            ["40001", "40P01"].includes(String(e.meta?.code))
          ))
      )
        throw e;
    }
}
export const preview = async (body: unknown) => quote(db, basket.parse(body));
orders.post("/orders", async (req, res) => {
  const userId = res.locals.uid,
    requestKey = z.uuid().parse(req.get("Idempotency-Key")),
    input = basket
      .extend({
        shipping: address.extend({ email }),
        paymentMethod: z.enum(["COD", "SIMULATED"]),
      })
      .parse(req.body);
  const result = await transaction(async (t) => {
    const existing = await t.order.findUnique({
      where: { userId_requestKey: { userId, requestKey } },
      include: details,
    });
    if (existing) return existing;
    const { items, couponId, ...totals } = await quote(t, input, true);
    const orderNumber = "NX-" + randomUUID().slice(0, 13).toUpperCase(),
      paymentMethod = input.paymentMethod;
    for (const line of items) {
      await t.product.update({
        where: { id: line.productId },
        data: {
          stockQuantity: { decrement: line.quantity },
          movements: {
            create: {
              quantityChange: -line.quantity,
              reason: orderNumber,
              updatedBy: userId,
            },
          },
        },
      });
    }
    const order = await t.order.create({
      data: {
        ...totals,
        requestKey,
        userId,
        orderNumber,
        paymentMethod,
        shippingAddressSnapshot: input.shipping,
        items: { create: items },
        history: {
          create: { status: "PLACED", note: "Order placed", updatedBy: userId },
        },
        payment: {
          create: {
            paymentMethod,
            transactionId: randomUUID(),
            amount: totals.totalAmount,
            status: "PENDING",
          },
        },
        ...(couponId ? { redemption: { create: { couponId, userId } } } : {}),
      },
      include: details,
    });
    await t.cartItem.deleteMany({
      where: {
        cart: { userId },
        productId: { in: items.map((i) => i.productId) },
      },
    });
    return order;
  });
  res.status(201).json(result);
});
export const flow: Stage[] = [
  "PLACED",
  "CONFIRMED",
  "PROCESSING",
  "PACKED",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
const cutoff = () => new Date(Date.now() - 900000);
export async function transition(
  t: Tx,
  id: string,
  actor: string,
  next: Stage,
  tracking?: string,
  owner?: string,
  failed = false,
) {
  const o = await t.order.findFirstOrThrow({
    where: { id, userId: owner },
    include: details,
  });
  const curr = o.orderStatus,
    cancel = next === "CANCELLED",
    returned = next === "RETURNED";
  if (next === curr && tracking !== undefined)
    return t.order.update({
      where: { id },
      data: {
        trackingNumber: tracking,
        history: {
          create: { status: curr, note: "Tracking updated", updatedBy: actor },
        },
      },
      include: details,
    });
  if (
    cancel
      ? !flow.slice(0, 4).includes(curr)
      : returned
        ? curr !== "DELIVERED"
        : !flow.includes(curr) || flow[flow.indexOf(curr) + 1] !== next
  )
    return fail(409, "Invalid order transition");
  if (!cancel && o.paymentMethod === "SIMULATED" && o.paymentStatus !== "PAID")
    return fail(409, "Awaiting simulated payment");
  let paymentStatus: Pay = o.paymentStatus;
  if (cancel || returned) {
    paymentStatus = failed
      ? "FAILED"
      : paymentStatus === "PAID"
        ? "REFUNDED"
        : "VOID";
    for (const i of o.items)
      await t.product.update({
        where: { id: i.productId },
        data: {
          stockQuantity: { increment: i.quantity },
          movements: {
            create: {
              reason: next + " " + o.orderNumber,
              updatedBy: actor,
              quantityChange: i.quantity,
            },
          },
        },
      });
    if (cancel) await t.couponRedemption.deleteMany({ where: { orderId: id } });
  } else if (next === "DELIVERED") paymentStatus = "PAID";
  if ((await t.user.findUniqueOrThrow({ where: { id: o.userId } })).notify)
    await t.notification.create({
      data: { userId: o.userId, title: o.orderNumber, message: next },
    });
  return t.order.update({
    where: { id, orderStatus: curr },
    data: {
      orderStatus: next,
      trackingNumber: tracking,
      paymentStatus,
      payment: { update: { status: paymentStatus } },
      history: {
        create: {
          status: next,
          note: failed ? "Simulation failed or expired" : next,
          updatedBy: actor,
        },
      },
    },
    include: details,
  });
}
export async function expire() {
  const where = {
    paymentMethod: "SIMULATED" as const,
    paymentStatus: "PENDING" as const,
    createdAt: { lt: cutoff() },
    orderStatus: "PLACED" as const,
  };
  for (const { id } of await db.order.findMany({
    where,
    select: { id: true },
    take: 100,
  }))
    await transaction(async (t) => {
      if (await t.order.findFirst({ where: { ...where, id } }))
        await transition(
          t,
          id,
          "expiry",
          "CANCELLED",
          undefined,
          undefined,
          true,
        );
    });
}
orders.get("/orders", async (_, res) =>
  res.json(
    await db.order.findMany({
      where: { userId: res.locals.uid },
      include: details,
      orderBy: { createdAt: "desc" },
    }),
  ),
);
orders.get(["/orders/:id", "/orders/:id/tracking"], async (req, res) =>
  res.json(
    await db.order.findFirstOrThrow({
      where: { id: String(req.params.id), userId: res.locals.uid },
      include: details,
    }),
  ),
);
orders.post("/orders/:id/cancel", async (req, res) =>
  res.json(
    await transaction((t) =>
      transition(
        t,
        req.params.id,
        res.locals.uid,
        "CANCELLED",
        undefined,
        res.locals.uid,
      ),
    ),
  ),
);
orders.post("/payments/create", async (req, res) =>
  res.json(
    await db.payment.findFirstOrThrow({
      where: {
        orderId: z.uuid().parse(req.body.orderId),
        paymentMethod: "SIMULATED",
        status: "PENDING",
        order: { userId: res.locals.uid, createdAt: { gte: cutoff() } },
      },
    }),
  ),
);
orders.post("/payments/verify", async (req, res) => {
  const { transactionId, outcome } = z
    .object({
      transactionId: z.uuid(),
      outcome: z.enum(["success", "failure"]),
    })
    .parse(req.body);
  res.json(
    await transaction(async (t) => {
      const p = await t.payment.findFirstOrThrow({
        where: {
          transactionId,
          status: "PENDING",
          paymentMethod: "SIMULATED",
          order: { userId: res.locals.uid, orderStatus: "PLACED" },
        },
      });
      if (outcome === "failure" || p.createdAt < cutoff())
        return transition(
          t,
          p.orderId,
          res.locals.uid,
          "CANCELLED",
          undefined,
          res.locals.uid,
          true,
        );
      return t.order.update({
        where: { id: p.orderId },
        data: {
          paymentStatus: "PAID",
          payment: { update: { status: "PAID" } },
        },
        include: details,
      });
    }),
  );
});
