import { Request, Response } from "express";
import { sendSuccess } from "../../utils/api-response.js";
import { referenceService } from "./reference.service.js";

export const referenceController = {
  async listCountries(req: Request, res: Response) {
    const data = await referenceService.listCountries(req.query.search as string | undefined);
    sendSuccess(res, data, "Reference countries retrieved");
  },

  async getCountryById(req: Request, res: Response) {
    const data = await referenceService.getCountryById(String(req.params.countryId));
    sendSuccess(res, data, "Reference country retrieved");
  },

  async getCountryCallingCode(req: Request, res: Response) {
    const data = await referenceService.getCountryCallingCode(String(req.params.countryId));
    sendSuccess(res, data, "Country calling code retrieved");
  },

  async getCountryMccs(req: Request, res: Response) {
    const data = await referenceService.getCountryMccs(String(req.params.countryId));
    sendSuccess(res, data, "Country MCCs retrieved");
  },

  async getCountryOperators(req: Request, res: Response) {
    const data = await referenceService.getCountryOperators(String(req.params.countryId), {
      mcc: req.query.mcc as string | undefined,
      search: req.query.search as string | undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    sendSuccess(res, data, "Country operators retrieved");
  },

  async getMncsByMcc(req: Request, res: Response) {
    const data = await referenceService.getMncsByMcc(String(req.params.mcc));
    sendSuccess(res, data, "MCC MNC assignments retrieved");
  },

  async listOperators(req: Request, res: Response) {
    const data = await referenceService.listOperators({
      search: req.query.search as string | undefined,
      mcc: req.query.mcc as string | undefined,
      countryId: req.query.countryId as string | undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    });
    sendSuccess(res, data, "Operators retrieved");
  },

  async listCurrencies(req: Request, res: Response) {
    const data = await referenceService.listCurrencies(req.query.search as string | undefined);
    sendSuccess(res, data, "ISO 4217 currencies retrieved");
  },

  async listTimezones(req: Request, res: Response) {
    const data = await referenceService.listTimezones(req.query.search as string | undefined);
    sendSuccess(res, data, "IANA timezones retrieved");
  },

  async listLanguages(req: Request, res: Response) {
    const data = await referenceService.listLanguages(req.query.search as string | undefined);
    sendSuccess(res, data, "ISO 639 languages retrieved");
  },

  async listNetworkTypes(_req: Request, res: Response) {
    const data = await referenceService.listNetworkTypes();
    sendSuccess(res, data, "Network types retrieved");
  },
};
