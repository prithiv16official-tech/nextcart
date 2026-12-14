import { db } from "../src/config/db";
import bcrypt from "bcrypt";
import { z } from "zod";
const email = z.email().parse(process.env.ADMIN_EMAIL).toLowerCase(),
  pw = z
    .string()
    .min(14)
    .refine((x) => Buffer.byteLength(x) <= 72)
    .parse(process.env.ADMIN_PASSWORD);
await db.user.create({
  data: {
    name: "Store manager",
    email,
    passwordHash: await bcrypt.hash(pw, 12),
    role: "ADMIN",
  },
});
console.log("Administrator created");
await db.$disconnect();
