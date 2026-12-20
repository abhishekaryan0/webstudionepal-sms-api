import type { Request, Response } from "express";
import { sendSuccess } from "../../utils/api-response.js";
import { userService } from "./user.service.js";
import type { CreateUserInput, ListUsersQuery, UpdateUserInput } from "./user.schema.js";

type IdParams = { id: string };

export const userController = {
  async list(_req: Request, res: Response) {
    const query = res.locals.validated.query as ListUsersQuery;
    sendSuccess(res, await userService.list(query));
  },

  async getById(req: Request<IdParams>, res: Response) {
    sendSuccess(res, await userService.getById(req.params.id));
  },

  async create(req: Request<unknown, unknown, CreateUserInput>, res: Response) {
    sendSuccess(res, await userService.create(req.body), "User created", 201);
  },

  async update(req: Request<IdParams, unknown, UpdateUserInput>, res: Response) {
    sendSuccess(res, await userService.update(req.params.id, req.body), "User updated");
  },

  async remove(req: Request<IdParams>, res: Response) {
    await userService.remove(req.params.id);
    res.status(204).send();
  },

  async listSessions(req: Request, res: Response) {
    const result = await userService.listSessions(req.query as Record<string, unknown>);
    res.json({
      success: true,
      message: "User sessions retrieved successfully",
      data: result.items,
      pagination: result.pagination,
    });
  },

  async revokeSession(req: Request<IdParams>, res: Response) {
    const result = await userService.revokeSession(req.params.id);
    sendSuccess(res, result, "User session terminated successfully");
  },
};
