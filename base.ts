import { db } from "../config/db";
import { Router, type RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { randomBytes, createHash } from "node:crypto";
import bcrypt from "bcrypt";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
export { db, z, Router };
export const fail = (status: number, message: string): never => {
  throw Object.assign(Error(message), { status });
};
export const key = z.string().min(32).parse(process.env.JWT_SECRET);
export const str = z.string().trim().min(1).max(200),
  qty = z.number().int().min(1).max(999),
  email = z.email().max(254).toLowerCase(),
  password = z
    .string()
    .min(10)
    .refine(
      (s) => Buffer.byteLength(s) <= 72,
      "Maximum password length is 72 bytes",
    );
export const address = z.object({
  fullName: str,
  phone: z.string().regex(/^\+?[0-9 -]{7,18}$/),
  addressLine1: str,
  addressLine2: z.string().max(200).optional(),
  city: str,
  state: str,
  postalCode: z.string().regex(/^\d{6}$/),
  country: z.literal("India"),
  isDefault: z.boolean().optional(),
});
export const profile = {
  id: true,
  name: true,
  role: true,
  email: true,
  phone: true,
  avatarUrl: true,
  notify: true,
  createdAt: true,
  isActive: true,
};
export const auth = Router(),
  account = Router();
const hash = (s: string) => createHash("sha256").update(s).digest("hex"),
  cookie = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict" as const,
    path: "/api/v1/auth",
  };
export const guard: RequestHandler = async (req, res, next) => {
  let sid: string;
  try {
    sid = (
      jwt.verify(req.headers.authorization?.slice(7) || "", key, {
        algorithms: ["HS256"],
      }) as { sid: string }
    ).sid;
  } catch {
    return fail(401, "Sign in required");
  }
  const session = await db.refreshToken.findUnique({
    where: { id: sid },
    include: { user: { select: profile } },
  });
  if (
    !session?.user.isActive ||
    session.revokedAt ||
    session.expiresAt <= new Date()
  )
    return fail(401, "Session expired");
  res.locals.uid = session.userId;
  res.locals.user = session.user;
  next();
};
auth.get("/me", guard, (_, res) => res.json(res.locals.user));
auth.post(
  "/:action",
  rateLimit({ windowMs: 60000, limit: 30 }),
  async (req, res) => {
    const old = hash(
        req.headers.cookie?.match(/(?:^|; *)nx=([^;]+)/)?.[1] || "",
      ),
      action = req.params.action;
    if (action === "logout") {
      await db.refreshToken.updateMany({
        where: { tokenHash: old },
        data: { revokedAt: new Date() },
      });
      res.clearCookie("nx", cookie).json({ ok: true });
      return;
    }
    const raw = randomBytes(48).toString("hex"),
      tokenHash = hash(raw),
      expiresAt = new Date(Date.now() + 7 * 86400000);
    let id: string, userId: string;
    if (action === "refresh") {
      const session = await db.refreshToken.updateManyAndReturn({
        where: {
          tokenHash: old,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          user: { isActive: true },
        },
        data: { tokenHash },
      });
      if (!session.length) return fail(401, "Sign in again");
      ({ id, userId } = session[0]);
      expiresAt.setTime(+session[0].expiresAt);
    } else {
      const mail = email.parse(req.body.email),
        pw = password.parse(req.body.password);
      if (action === "register")
        userId = (
          await db.user.create({
            data: {
              email: mail,
              name: str.parse(req.body.name),
              passwordHash: await bcrypt.hash(pw, 12),
            },
          })
        ).id;
      else if (action === "login") {
        const u = await db.user.findUnique({ where: { email: mail } });
        if (!u?.isActive || !(await bcrypt.compare(pw, u.passwordHash)))
          return fail(401, "Invalid login");
        userId = u.id;
      } else return fail(404, "Unknown action");
      id = (
        await db.refreshToken.create({ data: { tokenHash, userId, expiresAt } })
      ).id;
    }
    const user = await db.user.findUniqueOrThrow({
      where: { id: userId },
      select: profile,
    });
    res
      .cookie("nx", raw, { ...cookie, expires: expiresAt })
      .json({ user, token: jwt.sign({ sid: id }, key, { expiresIn: "10m" }) });
  },
);
account.get("/users/profile", (_, res) => res.json(res.locals.user));
account.patch("/users/profile", async (req, res) =>
  res.json(
    await db.user.update({
      where: { id: res.locals.uid },
      data: z
        .object({ name: str, phone: z.string().max(20), notify: z.boolean() })
        .partial()
        .parse(req.body),
      select: profile,
    }),
  ),
);
account.all(["/users/password", "/users/profile"], async (req, res) => {
  const remove = req.method === "DELETE" && req.path === "/users/profile";
  if (!remove && (req.method !== "PATCH" || req.path !== "/users/password"))
    return fail(405, "Invalid method");
  const userId = res.locals.uid,
    u = await db.user.findUniqueOrThrow({ where: { id: userId } });
  if (!(await bcrypt.compare(password.parse(req.body.current), u.passwordHash)))
    return fail(403, "Check current password");
  if (remove && u.role === "ADMIN") return fail(403, "Administrator protected");
  const passwordHash = remove
    ? "disabled"
    : await bcrypt.hash(password.parse(req.body.password), 12);
  await db.$transaction(async (t) => {
    if (remove) {
      await t.address.deleteMany({ where: { userId } });
      await t.wishlist.deleteMany({ where: { userId } });
      await t.cartItem.deleteMany({ where: { cart: { userId } } });
      await t.review.deleteMany({ where: { userId } });
      await t.notification.deleteMany({ where: { userId } });
      await t.subscriber.deleteMany({ where: { email: u.email } });
    }
    await t.user.update({
      where: { id: userId },
      data: remove
        ? {
            isActive: false,
            name: "Deleted user",
            email: userId + "@deleted.invalid",
            phone: null,
            avatarUrl: null,
            notify: false,
            passwordHash,
          }
        : { passwordHash },
    });
    await t.refreshToken.deleteMany({ where: { userId } });
  });
  res.clearCookie("nx", cookie).json({ ok: true });
});
account.get("/users/addresses", async (_, res) =>
  res.json(
    await db.address.findMany({
      where: { userId: res.locals.uid },
      orderBy: { isDefault: "desc" },
    }),
  ),
);
account.post("/users/addresses", async (req, res) =>
  res
    .status(201)
    .json(
      await db.address.create({
        data: { ...address.parse(req.body), userId: res.locals.uid },
      }),
    ),
);
account.patch("/users/addresses/:id", async (req, res) =>
  res.json(
    await db.address.update({
      where: { id: req.params.id, userId: res.locals.uid },
      data: address.parse(req.body),
    }),
  ),
);
account.delete("/users/addresses/:id", async (req, res) =>
  res.json(
    await db.address.delete({
      where: { id: req.params.id, userId: res.locals.uid },
    }),
  ),
);
account.get("/notifications", async (_, res) =>
  res.json(
    await db.notification.findMany({
      where: { userId: res.locals.uid },
      orderBy: { createdAt: "desc" },
      take: 30,
    }),
  ),
);
account.patch("/notifications/:id", async (req, res) =>
  res.json(
    await db.notification.update({
      where: { id: req.params.id, userId: res.locals.uid },
      data: { isRead: true },
    }),
  ),
);
