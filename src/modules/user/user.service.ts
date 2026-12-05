import bcrypt from "bcrypt";
import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ApiError } from "../../utils/api-error.js";
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from "./user.schema.js";

export const userService = {
  async list({ page, limit, search }: ListUsersQuery) {
    const where: Prisma.UserWhereInput = search
      ? {
          OR: [
            { name: { contains: search, mode: "insensitive" } },
            { email: { contains: search, mode: "insensitive" } },
          ],
        }
      : {};

    const [items, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          status: true,
          avatar: true,
          phone: true,
          lastLoginAt: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      prisma.user.count({ where }),
    ]);

    return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  },

  async getById(id: string) {
    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        avatar: true,
        phone: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) throw ApiError.notFound("User not found");
    return user;
  },

  async create(data: CreateUserInput) {
    const password = data.password || "WebstudioAdmin@2026";
    const passwordHash = await bcrypt.hash(password, 12);

    const user = await prisma.user.create({
      data: {
        name: data.name,
        email: data.email,
        passwordHash,
        role: data.role || "ADMIN",
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        avatar: true,
        phone: true,
        createdAt: true,
      },
    });

    return user;
  },

  async update(id: string, data: UpdateUserInput) {
    const updateData: Prisma.UserUpdateInput = {};
    if (data.name) updateData.name = data.name;
    if (data.email) updateData.email = data.email;
    if (data.role) updateData.role = data.role;
    if (data.password) updateData.passwordHash = await bcrypt.hash(data.password, 12);

    return prisma.user.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        status: true,
        avatar: true,
        phone: true,
        updatedAt: true,
      },
    });
  },

  async remove(id: string) {
    await prisma.user.delete({ where: { id } });
  },

  async listSessions() {
    const sessions = await prisma.session.findMany({
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const now = new Date();
    return sessions.map((s) => ({
      id: s.id,
      userId: s.userId,
      user: s.user,
      tokenPrefix: s.token.slice(0, 14) + "...",
      ipAddress: s.ipAddress || "::1",
      userAgent: s.userAgent || "Web Console / REST Client",
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      revokedAt: s.revokedAt,
      isExpired: now > new Date(s.expiresAt),
      isActive: !s.revokedAt && now <= new Date(s.expiresAt),
    }));
  },

  async revokeSession(sessionId: string) {
    await prisma.session.delete({
      where: { id: sessionId },
    });
    return { revoked: true, id: sessionId };
  },
};
