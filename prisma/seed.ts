import "dotenv/config";
import bcrypt from "bcrypt";
import { prisma } from "../src/lib/prisma.js";

export async function runSeed() {
  const email = process.env.ADMIN_EMAIL || "admin@webstudiosms.com";
  const password = process.env.ADMIN_PASSWORD || "WebstudioAdmin@2026";
  const name = process.env.ADMIN_NAME || "WebstudioSMS Super Admin";

  const passwordHash = await bcrypt.hash(password, 12);

  const admin = await prisma.user.upsert({
    where: { email },
    update: {},
    create: {
      name,
      email,
      passwordHash,
      role: "SUPER_ADMIN",
      status: "ACTIVE",
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      status: true,
      createdAt: true,
    },
  });

  console.log("Seeded admin user:", admin);
  return { admin };
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  /[/\\]seed\.(ts|js)$/.test(process.argv[1]);

if (isDirectExecution) {
  runSeed()
    .then(async () => {
      await prisma.$disconnect();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error("Seed failed:", err);
      await prisma.$disconnect();
      process.exit(1);
    });
}
