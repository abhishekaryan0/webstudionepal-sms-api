import { Router } from "express";
import { authenticate } from "../../middlewares/auth.js";
import { referenceController } from "./reference.controller.js";

const router = Router();
router.use(authenticate);

router.get("/countries", referenceController.listCountries);
router.get("/countries/:countryId", referenceController.getCountryById);
router.get("/countries/:countryId/calling-code", referenceController.getCountryCallingCode);
router.get("/countries/:countryId/mcc", referenceController.getCountryMccs);
router.get("/countries/:countryId/operators", referenceController.getCountryOperators);
router.get("/currencies", referenceController.listCurrencies);
router.get("/timezones", referenceController.listTimezones);
router.get("/languages", referenceController.listLanguages);
router.get("/mcc/:mcc/mnc", referenceController.getMncsByMcc);
router.get("/operators", referenceController.listOperators);
router.get("/network-types", referenceController.listNetworkTypes);

export default router;
