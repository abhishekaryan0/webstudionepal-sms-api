import bcrypt from "bcrypt";
import { prisma } from "../../lib/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { ApiError } from "../../utils/api-error.js";
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from "./user.schema.js";
import { parseListQuery } from "../../common/pagination/pagination.validation.js";
import { buildOrderBy, buildPaginationMeta } from "../../common/pagination/pagination.util.js";
import { buildTextSearchOr } from "../../common/search/search.util.js";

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

  async listSessions(rawQuery: Record<string, unknown> = {}) {
    const parsed = parseListQuery(rawQuery, {
      defaultLimit: 25,
      defaultSortBy: "createdAt",
      defaultSortOrder: "desc",
      allowedSortFields: ["createdAt", "expiresAt", "ipAddress"],
    });

    const where: any = {};
    const searchOr = buildTextSearchOr(parsed.search, ["ipAddress", "userAgent", "user.name", "user.email"]);
    if (searchOr) where.OR = searchOr;

    const now = new Date();
    if (parsed.status === "ACTIVE") {
      where.revokedAt = null;
      where.expiresAt = { gt: now };
    } else if (parsed.status === "EXPIRED") {
      where.expiresAt = { lte: now };
    } else if (parsed.status === "REVOKED") {
      where.revokedAt = { not: null };
    }

    const [sessions, totalRecords] = await Promise.all([
      prisma.session.findMany({
        where,
        skip: parsed.skip,
        take: parsed.take,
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
        orderBy: buildOrderBy(parsed.sortBy, parsed.sortOrder),
      }),
      prisma.session.count({ where }),
    ]);

    const items = sessions.map((s) => ({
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

    return {
      items,
      pagination: buildPaginationMeta(parsed.page, parsed.limit, totalRecords),
    };
  },

  async revokeSession(sessionId: string) {
    await prisma.session.delete({
      where: { id: sessionId },
    });
    return { revoked: true, id: sessionId };
  },
};
